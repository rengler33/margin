//! What Margin says to an agent: the standing instructions and the message
//! that opens each run. One text for every agent; an adapter only decides
//! how the instructions are delivered.

/// How to work on Margin's threads. Kept short: it rides along on every run.
pub const INSTRUCTIONS: &str = "\
You are answering review threads from Margin, the app the user reads and reviews this project's markdown in. A thread is anchored to a quote in one file, and is a question or a change request. The `margin` command is how you read and answer them.

- `margin thread show <id>` prints a thread: its quote, where that is in the file now, and every message.
- For a question: answer with `margin thread reply <id> \"<answer>\"`. Do not edit the file unless the thread asks for a change.
- For a change request: edit the file, then say what you changed with `margin thread reply <id> \"<what changed>\"`.
- Edit only the file the thread is on, and change only what the thread asks for.
- Do not resolve a thread unless you are asked to.
- A reply is read in a narrow panel beside the document: a few plain sentences, no headings or lists.
- If a reply contains quotes, backticks or `$`, pass `-` as the text and give it on standard input.
- Always answer through `margin thread reply`. Anything else you write is not shown to the user.";

/// The message for a run: the threads to handle, written out in full so the
/// agent needn't fetch them first.
pub fn message(rel_path: &str, threads: &[(i64, String)]) -> String {
    let mut out = match threads {
        [(id, _)] => format!("Margin thread {id} on {rel_path} is waiting for you.\n"),
        _ => format!(
            "{} Margin threads on {rel_path} are waiting for you. Handle each one, and reply to each.\n",
            threads.len()
        ),
    };
    for (_, described) in threads {
        out.push('\n');
        out.push_str(described);
    }
    out.push_str("\nReply with `margin thread reply <id> \"<text>\"`.\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_message_carries_each_thread() {
        let one = message(
            "docs/spec.md",
            &[(7, "Thread 7 · Question · open\n".into())],
        );
        assert_eq!(
            one,
            "Margin thread 7 on docs/spec.md is waiting for you.\n\
             \n\
             Thread 7 · Question · open\n\
             \n\
             Reply with `margin thread reply <id> \"<text>\"`.\n"
        );
        let two = message(
            "a.md",
            &[(1, "Thread 1\n".into()), (2, "Thread 2\n".into())],
        );
        assert!(two.starts_with("2 Margin threads on a.md are waiting for you."));
        assert!(two.contains("\nThread 1\n\nThread 2\n"));
    }
}
