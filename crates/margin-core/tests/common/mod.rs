//! Shared fixture: a real folder, optionally a real git repo, and an engine
//! with its own throwaway database.
#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use margin_core::{Engine, Project, SaveOutcome};
use tempfile::TempDir;

pub struct Fixture {
    _data: TempDir,
    _work: TempDir,
    pub engine: Engine,
    pub root: PathBuf,
}

impl Fixture {
    pub fn new() -> Fixture {
        let data = TempDir::new().unwrap();
        let work = TempDir::new().unwrap();
        // Canonical, so paths compare equal on platforms where the temp
        // directory is reached through a symlink (macOS).
        let root = work.path().canonicalize().unwrap().join("example");
        fs::create_dir(&root).unwrap();
        Fixture {
            engine: Engine::open(data.path()).unwrap(),
            _data: data,
            _work: work,
            root,
        }
    }

    pub fn write(&self, rel: &str, content: &str) {
        write(&self.root, rel, content);
    }

    pub fn read(&self, rel: &str) -> String {
        fs::read_to_string(self.root.join(rel)).unwrap()
    }

    pub fn open(&self) -> Project {
        self.engine.open_project(&self.root).unwrap()
    }

    pub fn git(&self, args: &[&str]) {
        git(&self.root, args);
    }

    pub fn init_git(&self) {
        self.git(&["init", "-q", "-b", "main"]);
    }

    pub fn commit_all(&self, message: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", message]);
    }
}

pub fn write(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

pub fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        // Isolate from the developer's own git configuration.
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Sam Rivera")
        .env("GIT_AUTHOR_EMAIL", "sam@example.com")
        .env("GIT_COMMITTER_NAME", "Sam Rivera")
        .env("GIT_COMMITTER_EMAIL", "sam@example.com")
        .output()
        .expect("git must be installed to run these tests");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Every path under `root`, for asserting Margin left nothing behind.
pub fn tree(root: &Path) -> Vec<String> {
    pub fn walk(dir: &Path, root: &Path, out: &mut Vec<String>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.file_name().unwrap() == ".git" {
                continue;
            }
            out.push(path.strip_prefix(root).unwrap().display().to_string());
            if path.is_dir() {
                walk(&path, root, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out.sort();
    out
}

pub fn file_id(project: &Project, rel: &str) -> i64 {
    project
        .state()
        .unwrap()
        .files
        .iter()
        .find(|f| f.rel_path == rel)
        .unwrap_or_else(|| panic!("{rel} not listed"))
        .id
}

pub fn saved(outcome: SaveOutcome) -> String {
    match outcome {
        SaveOutcome::Saved { hash, .. } => hash,
        SaveOutcome::Conflict { .. } => panic!("unexpected conflict"),
    }
}
