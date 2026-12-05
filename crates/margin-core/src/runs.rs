//! Sending threads to an agent: the queue, the runs, and Margin's sessions.
//!
//! Everything here is the same for every agent. A Send becomes a row in
//! `agent_runs`; one worker per project takes queued runs in order, asks the
//! agent's adapter how to start its tool, starts it through the
//! [`ProcessPort`], and turns its output into run state. The agent answers
//! through the `margin` command ([`crate::cli`]) and its edits are
//! attributed through the hook ([`Project::report_agent_edit`]).
//!
//! See `docs/specs/002-sending-threads.md`.

use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use rusqlite::{params, OptionalExtension, Row};

use crate::agents::{one_line, AgentAdapter, Agents, Availability, Env, RunEvent, RunRequest};
use crate::error::{Error, Result};
use crate::model::{
    AgentInfo, AgentState, ExternalSession, RunInfo, RunStatus, SessionInfo, ThreadInfo,
    ThreadKind, ThreadStatus,
};
use crate::now_ms;
use crate::process::{Exit, Killer, Launch, ProcessPort};
use crate::project::Project;
use crate::prompt;
use crate::store::Store;
use crate::threads::CommentAuthor;

/// The setting that names the agent projects use unless they choose one.
pub const DEFAULT_AGENT_SETTING: &str = "defaultAgent";
/// Runs looked at when working out what each thread last had done to it.
const RECENT_RUNS: usize = 200;

/// The setting that lets an agent which can't be held to one file run
/// anyway.
pub fn full_access_setting(agent: &str) -> String {
    format!("agentFullAccess:{agent}")
}

// ── Rows ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub(crate) struct RunRow {
    pub id: i64,
    pub project_id: String,
    pub agent: String,
    pub session_id: Option<String>,
    pub token: String,
    pub thread_ids: Vec<i64>,
    pub status: RunStatus,
    pub error: Option<String>,
    pub queued_at: i64,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct SessionRow {
    /// Margin's own session; `None` until a run has started one.
    pub session_id: Option<String>,
    /// The session of the agent's own this one is (or will be) a copy of.
    pub forked_from: Option<String>,
    pub in_terminal: bool,
    pub updated_at: i64,
}

const RUN_COLS: &str = "id, project_id, agent, session_id, token, thread_ids, status, error, \
     queued_at, started_at, ended_at";

fn run_from(row: &Row<'_>) -> rusqlite::Result<RunRow> {
    let thread_ids: String = row.get(5)?;
    Ok(RunRow {
        id: row.get(0)?,
        project_id: row.get(1)?,
        agent: row.get(2)?,
        session_id: row.get(3)?,
        token: row.get(4)?,
        thread_ids: serde_json::from_str(&thread_ids).unwrap_or_default(),
        status: RunStatus::parse(&row.get::<_, String>(6)?),
        error: row.get(7)?,
        queued_at: row.get(8)?,
        started_at: row.get(9)?,
        ended_at: row.get(10)?,
    })
}

impl Store {
    fn insert_run(&self, project_id: &str, agent: &str, thread_ids: &[i64]) -> Result<RunRow> {
        let token = uuid::Uuid::new_v4().to_string();
        let ids = serde_json::to_string(thread_ids).unwrap_or_else(|_| "[]".into());
        self.conn().execute(
            "INSERT INTO agent_runs (project_id, agent, token, thread_ids, status, queued_at)
             VALUES (?1, ?2, ?3, ?4, 'queued', ?5)",
            params![project_id, agent, token, ids, now_ms()],
        )?;
        self.run(self.conn().last_insert_rowid())?
            .ok_or_else(|| Error::Other("the run was not stored".into()))
    }

    pub(crate) fn run(&self, id: i64) -> Result<Option<RunRow>> {
        Ok(self
            .conn()
            .query_row(
                &format!("SELECT {RUN_COLS} FROM agent_runs WHERE id = ?1"),
                [id],
                run_from,
            )
            .optional()?)
    }

    /// The run a `MARGIN_RUN` token belongs to.
    pub(crate) fn run_by_token(&self, token: &str) -> Result<Option<RunRow>> {
        Ok(self
            .conn()
            .query_row(
                &format!("SELECT {RUN_COLS} FROM agent_runs WHERE token = ?1"),
                [token],
                run_from,
            )
            .optional()?)
    }

    /// Take the project's oldest queued run and mark it running.
    fn claim_next_run(&self, project_id: &str) -> Result<Option<RunRow>> {
        self.transaction(|s| {
            let next: Option<i64> = s
                .conn()
                .query_row(
                    "SELECT id FROM agent_runs WHERE project_id = ?1 AND status = 'queued'
                     ORDER BY id LIMIT 1",
                    [project_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(id) = next else {
                return Ok(None);
            };
            s.conn().execute(
                "UPDATE agent_runs SET status = 'running', started_at = ?2 WHERE id = ?1",
                params![id, now_ms()],
            )?;
            s.run(id)
        })
    }

    /// The project's most recent runs, oldest first.
    fn recent_runs(&self, project_id: &str, limit: usize) -> Result<Vec<RunRow>> {
        let mut stmt = self.conn().prepare(&format!(
            "SELECT {RUN_COLS} FROM agent_runs WHERE project_id = ?1 ORDER BY id DESC LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![project_id, limit as i64], run_from)?;
        let mut runs: Vec<RunRow> = rows.collect::<rusqlite::Result<_>>()?;
        runs.reverse();
        Ok(runs)
    }

    /// Every run that is waiting or working, in any project.
    fn active_runs(&self) -> Result<Vec<RunRow>> {
        let mut stmt = self.conn().prepare(&format!(
            "SELECT {RUN_COLS} FROM agent_runs WHERE status IN ('queued', 'running') ORDER BY id"
        ))?;
        let rows = stmt.query_map([], run_from)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn has_active_run(&self, project_id: &str) -> Result<bool> {
        Ok(self.conn().query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_runs
                           WHERE project_id = ?1 AND status IN ('queued', 'running'))",
            [project_id],
            |r| r.get(0),
        )?)
    }

    fn set_run_session(&self, id: i64, session: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE agent_runs SET session_id = ?2 WHERE id = ?1",
            params![id, session],
        )?;
        Ok(())
    }

    /// End a run, unless something else already has. Returns whether it did.
    fn finish_run(
        &self,
        id: i64,
        from: RunStatus,
        status: RunStatus,
        error: Option<&str>,
    ) -> Result<bool> {
        let changed = self.conn().execute(
            "UPDATE agent_runs SET status = ?3, error = ?4, ended_at = ?5
             WHERE id = ?1 AND status = ?2",
            params![id, from.as_str(), status.as_str(), error, now_ms()],
        )?;
        Ok(changed > 0)
    }

    /// Runs left unfinished by a Margin that is no longer running them.
    fn fail_abandoned_runs(&self) -> Result<()> {
        self.conn().execute(
            "UPDATE agent_runs SET status = 'failed', ended_at = ?1,
                    error = 'Margin quit before this finished.'
             WHERE status IN ('queued', 'running')",
            [now_ms()],
        )?;
        Ok(())
    }

    pub(crate) fn agent_session(
        &self,
        project_id: &str,
        agent: &str,
    ) -> Result<Option<SessionRow>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT session_id, forked_from, in_terminal, updated_at FROM agent_sessions
                 WHERE project_id = ?1 AND agent = ?2",
                params![project_id, agent],
                |r| {
                    Ok(SessionRow {
                        session_id: r.get(0)?,
                        forked_from: r.get(1)?,
                        in_terminal: r.get::<_, i64>(2)? != 0,
                        updated_at: r.get(3)?,
                    })
                },
            )
            .optional()?)
    }

    fn put_agent_session(&self, project_id: &str, agent: &str, row: &SessionRow) -> Result<()> {
        self.conn().execute(
            "INSERT INTO agent_sessions (project_id, agent, session_id, forked_from, in_terminal,
                                         updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(project_id, agent) DO UPDATE
                SET session_id = ?3, forked_from = ?4, in_terminal = ?5, updated_at = ?6",
            params![
                project_id,
                agent,
                row.session_id,
                row.forked_from,
                row.in_terminal as i64,
                row.updated_at
            ],
        )?;
        Ok(())
    }

    fn delete_agent_session(&self, project_id: &str, agent: &str) -> Result<()> {
        self.conn().execute(
            "DELETE FROM agent_sessions WHERE project_id = ?1 AND agent = ?2",
            params![project_id, agent],
        )?;
        Ok(())
    }

    /// Hand a session to, or take it back from, the agent's own tool.
    pub(crate) fn set_session_in_terminal(
        &self,
        project_id: &str,
        agent: &str,
        in_terminal: bool,
    ) -> Result<()> {
        self.conn().execute(
            "UPDATE agent_sessions SET in_terminal = ?3 WHERE project_id = ?1 AND agent = ?2",
            params![project_id, agent, in_terminal as i64],
        )?;
        Ok(())
    }

    fn session_run_count(&self, project_id: &str, session: &str) -> Result<usize> {
        Ok(self.conn().query_row(
            "SELECT COUNT(*) FROM agent_runs WHERE project_id = ?1 AND session_id = ?2",
            params![project_id, session],
            |r| r.get::<_, i64>(0),
        )? as usize)
    }

    /// Every session Margin has run in this project: its own, not the user's.
    fn margin_sessions(&self, project_id: &str) -> Result<HashSet<String>> {
        let mut stmt = self.conn().prepare(
            "SELECT DISTINCT session_id FROM agent_runs
             WHERE project_id = ?1 AND session_id IS NOT NULL",
        )?;
        let rows = stmt.query_map([project_id], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn project_agent(&self, project_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT agent FROM projects WHERE id = ?1",
                [project_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten())
    }

    fn set_project_agent(&self, project_id: &str, agent: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE projects SET agent = ?2 WHERE id = ?1",
            params![project_id, agent],
        )?;
        Ok(())
    }
}

// ── The runner ──────────────────────────────────────────────────────────────

/// What the runner needs from the world outside the engine.
pub struct RunnerConfig {
    pub agents: Agents,
    pub processes: Arc<dyn ProcessPort>,
    /// Where agents' tools are looked for, and what their processes get as
    /// `PATH`.
    pub env: Env,
    /// The `margin` binary agents call back into.
    pub margin: PathBuf,
    /// Called with a project's id whenever its runs or session change.
    pub on_change: Box<dyn Fn(&str) + Send + Sync>,
}

/// What to run in a terminal for "Open in Terminal".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalHandoff {
    pub cwd: PathBuf,
    /// The agent's own tool, resuming Margin's session.
    pub command: Vec<String>,
    /// To run once that exits: gives the session back to Margin.
    pub release: Vec<String>,
}

#[derive(Default)]
struct Live {
    /// Projects whose queue a worker thread is draining.
    workers: HashSet<String>,
    progress: HashMap<i64, String>,
    killers: HashMap<i64, Killer>,
    /// Running runs the user has asked to stop.
    stopping: HashSet<i64>,
}

struct Inner {
    store: Arc<Mutex<Store>>,
    data_dir: PathBuf,
    config: RunnerConfig,
    live: Mutex<Live>,
    idle: Condvar,
}

/// Runs agents for every project, one run per project at a time.
#[derive(Clone)]
pub struct Runner {
    inner: Arc<Inner>,
}

/// How a run ended.
struct Outcome {
    status: RunStatus,
    error: Option<String>,
}

impl Outcome {
    fn failed(reason: impl Into<String>) -> Outcome {
        Outcome {
            status: RunStatus::Failed,
            error: Some(reason.into()),
        }
    }
}

impl Runner {
    pub(crate) fn new(store: Arc<Mutex<Store>>, data_dir: PathBuf, config: RunnerConfig) -> Runner {
        let inner = Arc::new(Inner {
            store,
            data_dir,
            config,
            live: Mutex::new(Live::default()),
            idle: Condvar::new(),
        });
        // Whatever an earlier Margin left queued or running is over.
        let _ = inner.store().fail_abandoned_runs();
        inner.link_margin();
        Runner { inner }
    }

    /// Agents, the project's session and its runs, for the Threads tab.
    pub fn state(&self, project: &Project) -> Result<AgentState> {
        let inner = &self.inner;
        // Progress first: the lock order is live, then the store.
        let progress = inner.live().progress.clone();
        let store = inner.store();
        let adapter = inner.project_agent(&store, project.id())?;
        let agents: Vec<AgentInfo> = inner
            .config
            .agents
            .all()
            .iter()
            .map(|a| inner.agent_info(a.as_ref()))
            .collect();

        let row = store.agent_session(project.id(), adapter.id())?;
        let session = match &row {
            Some(row) => SessionInfo {
                started: row.session_id.is_some(),
                conversations: match &row.session_id {
                    Some(id) => store.session_run_count(project.id(), id)?,
                    None => 0,
                },
                updated_at: Some(row.updated_at),
                starts_from_copy: row.session_id.is_none() && row.forked_from.is_some(),
                in_terminal: row.in_terminal,
            },
            None => SessionInfo {
                started: false,
                conversations: 0,
                updated_at: None,
                starts_from_copy: false,
                in_terminal: false,
            },
        };

        // What is waiting or working, and how each thread's last run ended.
        let recent = store.recent_runs(project.id(), RECENT_RUNS)?;
        let mut latest: HashMap<i64, i64> = HashMap::new();
        for run in &recent {
            for thread in &run.thread_ids {
                latest.insert(*thread, run.id);
            }
        }
        let runs = recent
            .into_iter()
            .filter(|run| {
                run.status.is_active() || run.thread_ids.iter().any(|t| latest[t] == run.id)
            })
            .map(|run| run_info(run, &progress))
            .collect();

        Ok(AgentState {
            agent: inner.agent_info(adapter.as_ref()),
            agents,
            default_agent: inner.default_agent(&store)?.id().to_string(),
            session,
            runs,
        })
    }

    /// Queue a run that handles `thread_ids`: open questions and change
    /// requests on one file. Returns at once; the run starts when the
    /// project's queue is free.
    pub fn send(&self, project: &Project, thread_ids: &[i64]) -> Result<RunInfo> {
        let inner = &self.inner;
        let mut ids = thread_ids.to_vec();
        ids.sort_unstable();
        ids.dedup();
        if ids.is_empty() {
            return Err(Error::Other("There are no open threads to send".into()));
        }
        let run = {
            let store = inner.store();
            let adapter = inner.project_agent(&store, project.id())?;
            let name = adapter.display_name();
            let threads = ids
                .iter()
                .map(|id| project.owned_thread(&store, *id))
                .collect::<Result<Vec<_>>>()?;
            if threads.iter().any(|t| t.kind == ThreadKind::Note) {
                return Err(Error::Other("Notes are private and are never sent".into()));
            }
            if threads.iter().any(|t| t.status != ThreadStatus::Open) {
                return Err(Error::Other("Reopen the thread before sending it".into()));
            }
            if threads.iter().any(|t| t.file_id != threads[0].file_id) {
                return Err(Error::Other(
                    "Threads sent together must be on the same file".into(),
                ));
            }
            if store
                .agent_session(project.id(), adapter.id())?
                .is_some_and(|s| s.in_terminal)
            {
                return Err(Error::Other(format!(
                    "{name}'s session is open in Terminal. Choose Continue Here first."
                )));
            }
            let busy = store
                .recent_runs(project.id(), RECENT_RUNS)?
                .into_iter()
                .filter(|run| run.status.is_active())
                .any(|run| run.thread_ids.iter().any(|t| ids.contains(t)));
            if busy {
                return Err(Error::Other(format!("{name} already has this thread")));
            }
            store.insert_run(project.id(), adapter.id(), &ids)?
        };
        inner.clone().ensure_worker(project.id());
        inner.changed(project.id());
        Ok(run_info(run, &HashMap::new()))
    }

    /// Stop a run: a waiting one never starts, a working one is killed.
    pub fn stop(&self, project: &Project, run_id: i64) -> Result<()> {
        let inner = &self.inner;
        let killer = {
            let mut live = inner.live();
            let store = inner.store();
            let run = store
                .run(run_id)?
                .filter(|run| run.project_id == project.id())
                .ok_or_else(|| Error::Other(format!("unknown run {run_id}")))?;
            if store.finish_run(run.id, RunStatus::Queued, RunStatus::Stopped, None)? {
                None
            } else if run.status == RunStatus::Running {
                live.stopping.insert(run_id);
                live.killers.get(&run_id).cloned()
            } else {
                None
            }
        };
        if let Some(kill) = killer {
            kill();
        }
        inner.changed(project.id());
        Ok(())
    }

    /// Stop everything, as Margin quits: nothing waiting starts, and
    /// whatever is working is killed.
    pub fn stop_all(&self) {
        let inner = &self.inner;
        let mut projects = HashSet::new();
        let killers: Vec<Killer> = {
            let mut live = inner.live();
            let store = inner.store();
            for run in store.active_runs().unwrap_or_default() {
                let waiting = store
                    .finish_run(run.id, RunStatus::Queued, RunStatus::Stopped, None)
                    .unwrap_or(false);
                if !waiting {
                    // Working, or about to be: one that hasn't started its
                    // process yet is killed as soon as it does.
                    live.stopping.insert(run.id);
                }
                projects.insert(run.project_id);
            }
            live.killers.values().cloned().collect()
        };
        for kill in killers {
            kill();
        }
        for project in projects {
            inner.changed(&project);
        }
    }

    /// Forget the project's session with its agent; the next Send starts a
    /// fresh one.
    pub fn new_session(&self, project: &Project) -> Result<()> {
        self.change_session(project, |store, adapter| {
            store.delete_agent_session(project.id(), adapter.id())
        })
    }

    /// The agent's own sessions in this project's folder, newest first,
    /// without the ones Margin itself made.
    pub fn external_sessions(&self, project: &Project) -> Result<Vec<ExternalSession>> {
        let inner = &self.inner;
        let (adapter, mine) = {
            let store = inner.store();
            (
                inner.project_agent(&store, project.id())?,
                store.margin_sessions(project.id())?,
            )
        };
        if !adapter.capabilities().fork {
            return Ok(Vec::new());
        }
        let mut sessions = adapter.list_sessions(&inner.config.env, project.root())?;
        sessions.retain(|s| !mine.contains(&s.id));
        sessions.sort_by_key(|s| std::cmp::Reverse(s.last_used_at));
        Ok(sessions)
    }

    /// Make the next run start from a copy of one of the agent's own
    /// sessions. The original is never written to.
    pub fn start_from(&self, project: &Project, session_id: &str) -> Result<()> {
        self.change_session(project, |store, adapter| {
            if !adapter.capabilities().fork {
                return Err(Error::Other(format!(
                    "{} can't start from an existing session",
                    adapter.display_name()
                )));
            }
            store.put_agent_session(
                project.id(),
                adapter.id(),
                &SessionRow {
                    session_id: None,
                    forked_from: Some(session_id.to_string()),
                    in_terminal: false,
                    updated_at: now_ms(),
                },
            )
        })
    }

    /// Choose which agent this project uses. Each keeps its own session.
    pub fn set_agent(&self, project: &Project, agent: &str) -> Result<()> {
        self.change_session(project, |store, _| {
            self.inner.known(agent)?;
            store.set_project_agent(project.id(), agent)
        })
    }

    /// Choose the agent for projects that haven't chosen one.
    pub fn set_default_agent(&self, agent: &str) -> Result<()> {
        self.inner.known(agent)?;
        self.inner.store().set_setting(DEFAULT_AGENT_SETTING, agent)
    }

    /// Hand the session to the agent's own tool. Margin stops sending to it
    /// until [`Runner::continue_here`], so the two never write to it at once.
    pub fn open_in_terminal(&self, project: &Project) -> Result<TerminalHandoff> {
        let inner = &self.inner;
        let mut handoff = None;
        self.change_session(project, |store, adapter| {
            let name = adapter.display_name();
            let session = store
                .agent_session(project.id(), adapter.id())?
                .and_then(|s| s.session_id)
                .ok_or_else(|| {
                    Error::Other(format!(
                        "Send a thread to {name} first; there is no session yet"
                    ))
                })?;
            let Availability::Ready { program } = adapter.detect(&inner.config.env) else {
                return Err(Error::Other(format!(
                    "{name} isn't installed. {}",
                    adapter.install_hint()
                )));
            };
            store.set_session_in_terminal(project.id(), adapter.id(), true)?;
            handoff = Some(TerminalHandoff {
                cwd: project.root().to_path_buf(),
                command: adapter.resume_command(&program, &session),
                release: vec![
                    inner.config.margin.display().to_string(),
                    "session".into(),
                    "release".into(),
                    project.id().to_string(),
                    adapter.id().to_string(),
                ],
            });
            Ok(())
        })?;
        handoff.ok_or_else(|| Error::Other("the session could not be handed over".into()))
    }

    /// The user is back from the terminal: Margin may send again.
    pub fn continue_here(&self, project: &Project) -> Result<()> {
        {
            let store = self.inner.store();
            let adapter = self.inner.project_agent(&store, project.id())?;
            store.set_session_in_terminal(project.id(), adapter.id(), false)?;
        }
        self.inner.changed(project.id());
        Ok(())
    }

    /// Block until no run is waiting or working. For tests.
    pub fn wait_idle(&self) {
        let mut live = self.inner.live();
        while !live.workers.is_empty() {
            live = self
                .inner
                .idle
                .wait(live)
                .unwrap_or_else(|e| e.into_inner());
        }
    }

    /// Change something about the project's session, which must not have a
    /// run in flight.
    fn change_session(
        &self,
        project: &Project,
        change: impl FnOnce(&Store, &dyn AgentAdapter) -> Result<()>,
    ) -> Result<()> {
        {
            let store = self.inner.store();
            let adapter = self.inner.project_agent(&store, project.id())?;
            if store.has_active_run(project.id())? {
                return Err(Error::Other(format!(
                    "Wait for {} to finish, or stop it, first",
                    adapter.display_name()
                )));
            }
            change(&store, adapter.as_ref())?;
        }
        self.inner.changed(project.id());
        Ok(())
    }
}

fn run_info(run: RunRow, progress: &HashMap<i64, String>) -> RunInfo {
    RunInfo {
        progress: (run.status == RunStatus::Running)
            .then(|| progress.get(&run.id).cloned())
            .flatten(),
        id: run.id,
        agent: run.agent,
        thread_ids: run.thread_ids,
        status: run.status,
        error: run.error,
        queued_at: run.queued_at,
        started_at: run.started_at,
        ended_at: run.ended_at,
    }
}

impl Inner {
    fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Always taken before the store when both are needed.
    fn live(&self) -> MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn changed(&self, project_id: &str) {
        (self.config.on_change)(project_id);
    }

    fn known(&self, agent: &str) -> Result<&Arc<dyn AgentAdapter>> {
        self.config
            .agents
            .get(agent)
            .ok_or_else(|| Error::Other(format!("Margin doesn't know an agent called {agent}")))
    }

    fn default_agent(&self, store: &Store) -> Result<&Arc<dyn AgentAdapter>> {
        let agents = &self.config.agents;
        Ok(store
            .setting(DEFAULT_AGENT_SETTING)?
            .and_then(|id| agents.get(&id))
            .unwrap_or_else(|| agents.first()))
    }

    /// The agent a project uses: its own choice, else the default.
    fn project_agent(&self, store: &Store, project_id: &str) -> Result<&Arc<dyn AgentAdapter>> {
        match store
            .project_agent(project_id)?
            .and_then(|id| self.config.agents.get(&id))
        {
            Some(adapter) => Ok(adapter),
            None => self.default_agent(store),
        }
    }

    fn agent_info(&self, adapter: &dyn AgentAdapter) -> AgentInfo {
        AgentInfo {
            id: adapter.id().to_string(),
            name: adapter.display_name().to_string(),
            installed: matches!(adapter.detect(&self.config.env), Availability::Ready { .. }),
            install_hint: adapter.install_hint().to_string(),
            can_fork: adapter.capabilities().fork,
        }
    }

    /// The folder put first on an agent's `PATH`, holding `margin`.
    fn bin_dir(&self) -> PathBuf {
        if cfg!(unix) {
            self.data_dir.join("bin")
        } else {
            // No symlinks to lean on: the binary's own folder.
            self.config
                .margin
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_default()
        }
    }

    /// Make `margin` resolve to this binary whatever it is called on disk
    /// (inside an app bundle it may not be `margin`, or on anyone's path).
    fn link_margin(&self) {
        #[cfg(unix)]
        {
            let dir = self.bin_dir();
            let link = dir.join("margin");
            if std::fs::read_link(&link).ok().as_deref() == Some(self.config.margin.as_path()) {
                return;
            }
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::remove_file(&link);
            let _ = std::os::unix::fs::symlink(&self.config.margin, &link);
        }
    }

    /// Start a worker for the project's queue unless one is already going.
    fn ensure_worker(self: Arc<Self>, project_id: &str) {
        let mut live = self.live();
        if !live.workers.insert(project_id.to_string()) {
            return;
        }
        drop(live);
        let inner = self.clone();
        let id = project_id.to_string();
        let spawned = std::thread::Builder::new()
            .name("margin-agent-run".into())
            .spawn(move || inner.work(&id));
        if spawned.is_err() {
            // No thread, no worker: the runs stay queued for the next Send.
            self.live().workers.remove(project_id);
            self.idle.notify_all();
        }
    }

    /// Run the project's queued runs one at a time until there are none.
    fn work(&self, project_id: &str) {
        loop {
            let run = {
                let mut live = self.live();
                match self.store().claim_next_run(project_id) {
                    Ok(Some(run)) => run,
                    _ => {
                        // Checked under the lock `send` takes to start a
                        // worker, so a run queued just now isn't stranded.
                        live.workers.remove(project_id);
                        self.idle.notify_all();
                        return;
                    }
                }
            };
            self.changed(project_id);

            let outcome = catch_unwind(AssertUnwindSafe(|| self.drive(&run)))
                .unwrap_or_else(|_| Outcome::failed("Margin hit an internal error."));
            {
                let mut live = self.live();
                live.progress.remove(&run.id);
                live.killers.remove(&run.id);
                live.stopping.remove(&run.id);
                let _ = self.store().finish_run(
                    run.id,
                    RunStatus::Running,
                    outcome.status,
                    outcome.error.as_deref(),
                );
            }
            self.changed(project_id);
        }
    }

    /// One run, start to finish.
    fn drive(&self, run: &RunRow) -> Outcome {
        match self.try_drive(run) {
            Ok(outcome) => outcome,
            Err(e) => Outcome::failed(one_line(&e.to_string())),
        }
    }

    fn try_drive(&self, run: &RunRow) -> Result<Outcome> {
        let agents = &self.config.agents;
        let Some(adapter) = agents.get(&run.agent) else {
            return Ok(Outcome::failed(format!(
                "Margin no longer knows the agent \"{}\".",
                run.agent
            )));
        };
        let name = adapter.display_name();
        let capabilities = adapter.capabilities();
        let program = match adapter.detect(&self.config.env) {
            Availability::Ready { program } => program,
            Availability::NotInstalled => {
                return Ok(Outcome::failed(format!(
                    "{name} isn't installed. {}",
                    adapter.install_hint()
                )))
            }
            Availability::NotSignedIn => {
                return Ok(Outcome::failed(format!(
                    "{name} isn't signed in. {}",
                    adapter.install_hint()
                )))
            }
        };

        let project = {
            let store = self.store();
            let row = store
                .project(&run.project_id)?
                .ok_or_else(|| Error::Other("The project is no longer in Margin.".into()))?;
            if !capabilities.restrict_edits
                && store
                    .setting(&full_access_setting(adapter.id()))?
                    .as_deref()
                    != Some("true")
            {
                return Ok(Outcome::failed(format!(
                    "{name} can't be limited to one file. Allow it full write access in Settings to use it."
                )));
            }
            Project::new(self.store.clone(), self.data_dir.join("tmp"), &row)
        };

        // The threads as they are now: one may have been resolved or
        // deleted while this waited its turn.
        let threads: Vec<ThreadInfo> = run
            .thread_ids
            .iter()
            .filter_map(|id| project.thread(*id).ok())
            .filter(|t| t.status == ThreadStatus::Open && t.kind != ThreadKind::Note)
            .collect();
        let Some(first) = threads.first() else {
            return Ok(Outcome::failed("The thread is no longer open."));
        };
        let file = project.read_file(first.file_id)?.rel_path;
        let described = threads
            .iter()
            .map(|t| Ok((t.id, project.describe_thread(t)?)))
            .collect::<Result<Vec<_>>>()?;
        let message = prompt::message(&file, &described);

        let session = self
            .store()
            .agent_session(&run.project_id, adapter.id())?
            .unwrap_or_default();
        if session.in_terminal {
            return Ok(Outcome::failed(format!(
                "{name}'s session is open in Terminal. Choose Continue Here, then send again."
            )));
        }
        let resume = session
            .session_id
            .as_deref()
            .filter(|_| capabilities.resume);
        let fork_from = match resume {
            Some(_) => None,
            None => session.forked_from.as_deref().filter(|_| capabilities.fork),
        };
        if let Some(session) = resume {
            self.store().set_run_session(run.id, session)?;
        }

        let agent_dir = self.data_dir.join("agents").join(adapter.id());
        std::fs::create_dir_all(&agent_dir).map_err(|e| Error::io(&agent_dir, e))?;
        let spec = adapter.command(&RunRequest {
            project: project.root(),
            program: &program,
            session: resume,
            fork_from,
            message: &message,
            instructions: prompt::INSTRUCTIONS,
            file: &file,
            token: &run.token,
            margin: &self.config.margin,
            data_dir: &agent_dir,
        });
        for (path, content) in &spec.files {
            // An adapter gets to write in its own folder and nowhere else.
            if !path.starts_with(&agent_dir) || path.components().any(|c| c.as_os_str() == "..") {
                return Err(Error::Other(format!(
                    "{name}'s adapter tried to write outside Margin's data folder"
                )));
            }
            std::fs::write(path, content).map_err(|e| Error::io(path, e))?;
        }

        let mut env = spec.env;
        env.push(("MARGIN_RUN".into(), run.token.clone()));
        env.push((
            "MARGIN_DATA_DIR".into(),
            self.data_dir.display().to_string(),
        ));
        let path = std::iter::once(self.bin_dir()).chain(self.config.env.path.iter().cloned());
        if let Ok(path) = std::env::join_paths(path) {
            env.push(("PATH".into(), path.to_string_lossy().into_owned()));
        }
        let mut process = self
            .config
            .processes
            .spawn(&Launch {
                program: spec.program,
                args: spec.args,
                env,
                cwd: project.root().to_path_buf(),
            })
            .map_err(|e| Error::Other(format!("{name} couldn't be started: {e}")))?;
        {
            let mut live = self.live();
            let kill = process.killer();
            if live.stopping.contains(&run.id) {
                kill();
            }
            live.killers.insert(run.id, kill);
        }

        let mut failed = None;
        let mut finished = false;
        let mut said = None;
        while let Some(line) = process.next_line() {
            for event in adapter.parse_output(&line) {
                match event {
                    RunEvent::SessionStarted(id) => {
                        let store = self.store();
                        store.set_run_session(run.id, &id)?;
                        store.put_agent_session(
                            &run.project_id,
                            adapter.id(),
                            &SessionRow {
                                session_id: Some(id),
                                forked_from: session.forked_from.clone(),
                                in_terminal: false,
                                updated_at: now_ms(),
                            },
                        )?;
                    }
                    RunEvent::Progress(text) => {
                        self.live().progress.insert(run.id, text);
                        self.changed(&run.project_id);
                    }
                    RunEvent::Reply(text) => said = Some(text),
                    RunEvent::Finished => finished = true,
                    RunEvent::Failed(reason) => failed = Some(reason),
                }
            }
        }
        let exit = process.wait();

        if self.live().stopping.contains(&run.id) {
            return Ok(Outcome {
                status: RunStatus::Stopped,
                error: None,
            });
        }
        if let Some(reason) = failed {
            return Ok(Outcome::failed(reason));
        }
        if !finished && !exit.success {
            return Ok(Outcome::failed(exit_reason(name, &exit)));
        }

        // An agent that answered in its own output instead of through the
        // command still gets its answer into the thread, when there is only
        // one thread it can belong to.
        if let ([thread], Some(text)) = (&threads[..], said) {
            if !self.store().run_commented(run.id, thread.id)? {
                let author = CommentAuthor::Ai {
                    name,
                    run_id: run.id,
                };
                project.reply_as(thread.id, &text, author)?;
            }
        }
        Ok(Outcome {
            status: RunStatus::Done,
            error: None,
        })
    }
}

/// Why a tool that exited badly without saying so did, as best we can tell.
fn exit_reason(name: &str, exit: &Exit) -> String {
    let last = exit
        .stderr
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .map(one_line);
    match (last, exit.code) {
        (Some(line), _) => line,
        (None, Some(code)) => format!("{name} stopped unexpectedly (exit code {code})."),
        (None, None) => format!("{name} stopped unexpectedly."),
    }
}
