//! Several windows of the program may run at once, each with a crash-recovery copy of its own.
//!
//! Every running program holds a numbered slot by locking `slot-N.lock`; the system lets go of the
//! lock however the program ends. A recovery copy in a slot nobody holds was therefore left by a
//! crash, and the next start takes that slot over and offers the copy.
//!
//! The app manages a [`Session`] and registers the commands below.
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

/// How many retired recovery snapshots are kept in `autosave/history`.
const AUTOSAVE_HISTORY: usize = 20;
const MAX_SLOTS: usize = 99;

struct Slot {
    n: usize,
    /// Held for as long as the slot is ours.
    _lock: File,
}

/// `Err` when the folder cannot be used: then there is no autosave, but the program works.
pub struct Session {
    inner: Mutex<Result<(PathBuf, Slot), String>>,
    /// Extensions of the project files the app opens; the first is its own format.
    exts: &'static [&'static str],
}

/// Slot 1 keeps the name used before there were slots, so an older copy is still found.
fn recovery(dir: &Path, n: usize) -> PathBuf {
    dir.join(if n == 1 { "recovery.json".into() } else { format!("recovery-{n}.json") })
}

/// Which project file the program in a slot has open.
fn open_note(dir: &Path, n: usize) -> PathBuf {
    dir.join(format!("open-{n}.txt"))
}

fn try_slot(dir: &Path, n: usize) -> Option<Slot> {
    let lock = File::options().create(true).truncate(false).write(true).open(dir.join(format!("slot-{n}.lock"))).ok()?;
    lock.try_lock().ok()?;
    Some(Slot { n, _lock: lock })
}

/// A slot left behind with a recovery copy in it.
fn abandoned(dir: &Path) -> Option<Slot> {
    (1..=MAX_SLOTS).filter(|&n| recovery(dir, n).exists()).find_map(|n| try_slot(dir, n))
}

fn enter(dir: &Path, slot: Slot) -> Slot {
    let _ = std::fs::remove_file(open_note(dir, slot.n));
    slot
}

fn retire(dir: &Path, n: usize, ext: &str) -> Result<(), String> {
    let path = recovery(dir, n);
    if !path.exists() {
        return Ok(());
    }
    let history = dir.join("history");
    std::fs::create_dir_all(&history).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    // The slot number keeps two programs from writing the same name.
    std::fs::rename(&path, history.join(format!("recovery-{stamp}-{n}.{ext}"))).map_err(|e| e.to_string())?;
    let mut old: Vec<_> = std::fs::read_dir(&history)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == ext))
        .collect();
    // Names carry the time, so sorting by name sorts by age.
    old.sort();
    for p in old.iter().take(old.len().saturating_sub(AUTOSAVE_HISTORY)) {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

impl Session {
    pub fn start(dir: Result<PathBuf, String>, exts: &'static [&'static str]) -> Self {
        let slot = dir.and_then(|dir| {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let slot = abandoned(&dir).or_else(|| (1..=MAX_SLOTS).find_map(|n| try_slot(&dir, n))).ok_or("no free autosave slot")?;
            let slot = enter(&dir, slot);
            Ok((dir, slot))
        });
        Self { inner: Mutex::new(slot), exts }
    }

    fn with<T>(&self, f: impl FnOnce(&Path, &mut Slot) -> Result<T, String>) -> Result<T, String> {
        let mut inner = self.inner.lock().unwrap();
        let (dir, slot) = inner.as_mut().map_err(|e| e.clone())?;
        f(dir, slot)
    }

    fn write(&self, contents: &str) -> Result<(), String> {
        self.with(|dir, slot| crate::files::write_text(&recovery(dir, slot.n).to_string_lossy(), contents))
    }

    /// The copy in our slot; with none there, that of another crashed program, whose slot we take.
    fn read(&self) -> Result<Option<String>, String> {
        self.with(|dir, slot| {
            if !recovery(dir, slot.n).exists() {
                if let Some(other) = abandoned(dir) {
                    *slot = enter(dir, other);
                }
            }
            Ok(std::fs::read_to_string(recovery(dir, slot.n)).ok())
        })
    }

    fn clear(&self) -> Result<(), String> {
        self.with(|dir, slot| retire(dir, slot.n, self.exts[0]))
    }

    fn waiting(&self) -> Result<usize, String> {
        self.with(|dir, slot| Ok((1..=MAX_SLOTS).filter(|&n| n != slot.n && recovery(dir, n).exists() && try_slot(dir, n).is_some()).count()))
    }

    fn note_open(&self, path: Option<String>) -> Result<(), String> {
        self.with(|dir, slot| match path {
            Some(p) => std::fs::write(open_note(dir, slot.n), p).map_err(|e| e.to_string()),
            None => {
                let _ = std::fs::remove_file(open_note(dir, slot.n));
                Ok(())
            }
        })
    }

    fn open_elsewhere(&self, path: &str) -> Result<bool, String> {
        let real = |p: &str| std::fs::canonicalize(p).unwrap_or_else(|_| p.into());
        let wanted = real(path);
        self.with(|dir, slot| {
            Ok((1..=MAX_SLOTS).any(|n| {
                n != slot.n && std::fs::read_to_string(open_note(dir, n)).is_ok_and(|p| real(&p) == wanted) && try_slot(dir, n).is_none()
            }))
        })
    }
}

/// Crash-recovery copy of the open project; separate from the user's project file.
#[tauri::command(async)]
pub fn autosave_write(session: State<'_, Session>, contents: String) -> Result<(), String> {
    session.write(&contents)
}

#[tauri::command]
pub fn autosave_read(session: State<'_, Session>) -> Result<Option<String>, String> {
    session.read()
}

/// Retires the recovery snapshot: it is moved to `history` (newest 20 kept) rather than
/// deleted, so work is never lost when a project is opened or recovery is declined.
#[tauri::command]
pub fn autosave_clear(session: State<'_, Session>) -> Result<(), String> {
    session.clear()
}

/// How many more recovery copies crashed programs left behind.
#[tauri::command]
pub fn autosave_waiting(session: State<'_, Session>) -> Result<usize, String> {
    session.waiting()
}

/// Lets other running programs know which project file is open here.
#[tauri::command]
pub fn session_project(session: State<'_, Session>, path: Option<String>) -> Result<(), String> {
    session.note_open(path)
}

#[tauri::command]
pub fn open_elsewhere(session: State<'_, Session>, path: String) -> Result<bool, String> {
    session.open_elsewhere(&path)
}

/// The project named on the command line, as a double-click in the file manager does.
#[tauri::command]
pub fn startup_file(session: State<'_, Session>) -> Option<String> {
    project_in(session.exts, std::env::args_os().skip(1).map(PathBuf::from), &std::env::current_dir().unwrap_or_default())
}

fn project_in(exts: &[&str], mut args: impl Iterator<Item = PathBuf>, cwd: &Path) -> Option<String> {
    args.find(|p| p.extension().is_some_and(|e| exts.iter().any(|x| e.eq_ignore_ascii_case(x))))
        .map(|p| cwd.join(p).to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("edit-session-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn running_programs_keep_their_copies_apart() {
        let d = dir("apart");
        let a = Session::start(Ok(d.clone()), &["vproj"]);
        a.write("A").unwrap();
        let b = Session::start(Ok(d.clone()), &["vproj"]);
        assert_eq!(b.read().unwrap(), None);
        b.write("B").unwrap();
        b.clear().unwrap();
        assert_eq!(a.read().unwrap().as_deref(), Some("A"));
        assert_eq!(b.waiting().unwrap(), 0);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn copies_left_by_crashes_are_offered_one_after_another() {
        let d = dir("crash");
        let (a, b) = (Session::start(Ok(d.clone()), &["vproj"]), Session::start(Ok(d.clone()), &["vproj"]));
        a.write("A").unwrap();
        b.write("B").unwrap();
        drop((a, b));
        let c = Session::start(Ok(d.clone()), &["vproj"]);
        assert_eq!(c.read().unwrap().as_deref(), Some("A"));
        assert_eq!(c.waiting().unwrap(), 1);
        c.clear().unwrap();
        assert_eq!(c.read().unwrap().as_deref(), Some("B"));
        c.clear().unwrap();
        assert_eq!(c.read().unwrap(), None);
        assert_eq!(std::fs::read_dir(d.join("history")).unwrap().count(), 2);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn knows_a_project_open_in_another_running_program() {
        let d = dir("open");
        let (a, b) = (Session::start(Ok(d.clone()), &["vproj"]), Session::start(Ok(d.clone()), &["vproj"]));
        a.note_open(Some("/x/film.vproj".into())).unwrap();
        assert!(b.open_elsewhere("/x/film.vproj").unwrap());
        assert!(!a.open_elsewhere("/x/film.vproj").unwrap());
        drop(a);
        assert!(!b.open_elsewhere("/x/film.vproj").unwrap());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn finds_the_project_among_arguments() {
        let find = |args: &[&str]| project_in(&["vproj", "vpj"], args.iter().map(PathBuf::from), Path::new("/home/x"));
        assert_eq!(find(&["--flag", "clip.mp4"]), None);
        assert_eq!(find(&["/p/Mój film.VPROJ"]).as_deref(), Some("/p/Mój film.VPROJ"));
        assert_eq!(find(&["old.vpj", "b.vproj"]).as_deref(), Some("/home/x/old.vpj"));
    }
}
