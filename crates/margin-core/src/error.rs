use std::path::PathBuf;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("{}: {source}", path.display())]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("{} is not valid UTF-8, so Margin can't open it as markdown", .0.display())]
    NotUtf8(PathBuf),

    #[error("{} doesn't exist", .0.display())]
    NotFound(PathBuf),

    #[error("{} isn't a markdown file", .0.display())]
    NotMarkdown(PathBuf),

    #[error("unknown file id {0}")]
    UnknownFile(i64),

    #[error("unknown revision id {0}")]
    UnknownRevision(i64),

    #[error("stored content for {0} is missing or corrupt")]
    CorruptBlob(String),

    #[error("{0}")]
    Other(String),
}

impl Error {
    pub fn io(path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        Error::Io {
            path: path.into(),
            source,
        }
    }
}

/// Attach a path to an `io::Result`.
pub(crate) trait IoContext<T> {
    fn at(self, path: &std::path::Path) -> Result<T>;
}

impl<T> IoContext<T> for std::io::Result<T> {
    fn at(self, path: &std::path::Path) -> Result<T> {
        self.map_err(|e| Error::io(path, e))
    }
}
