//! Keeps the computer from falling asleep by itself, because a phone cannot
//! wake it (ADR-0029). The screen still goes dark, and closing the lid still
//! puts it to sleep.

pub use system::Awake;

/// The system's own tool holds it awake, for as long as that runs.
#[cfg(unix)]
mod system {
    use std::process::Stdio;

    use tokio::process::Child;

    use crate::runner;

    /// For as long as this lives.
    pub struct Awake {
        _keeper: Option<Child>,
    }

    impl Awake {
        /// Without it remote control works too, until the computer sleeps, so
        /// a system that lacks the tool is no reason to stop.
        pub fn stay() -> Self {
            let (program, args) = keeper(&std::process::id().to_string());
            let keeper = runner::os_command(program, &args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .spawn();
            if let Err(why) = &keeper {
                eprintln!("remote control: could not keep the computer awake: {why}");
            }
            Self {
                _keeper: keeper.ok(),
            }
        }

        #[cfg(test)]
        fn keeper_id(&self) -> Option<u32> {
            self._keeper.as_ref().and_then(Child::id)
        }
    }

    /// Both end with the process of this id, which may not get to say goodbye.
    fn keeper(mota: &str) -> (&'static str, Vec<String>) {
        if cfg!(target_os = "macos") {
            return ("caffeinate", owned(&["-i", "-w", mota]));
        }
        let args = [
            "--what=idle",
            "--who=Mota Editor",
            "--why=Remote control is on",
            "tail",
            "--follow",
            &format!("--pid={mota}"),
            "/dev/null",
        ];
        ("systemd-inhibit", owned(&args))
    }

    fn owned(args: &[&str]) -> Vec<String> {
        args.iter().map(|&arg| arg.to_owned()).collect()
    }

    #[cfg(all(test, target_os = "macos"))]
    mod tests {
        use std::time::Duration;

        use super::*;

        async fn is_holding(keeper: u32) -> bool {
            let args = owned(&["-g", "assertions"]);
            let listed = runner::os_command("pmset", &args).output().await.unwrap();
            let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
            listed
                .lines()
                .any(|line| line.contains(&format!("pid {keeper}(caffeinate)")))
        }

        async fn comes_to_be(wanted: bool, keeper: u32) -> bool {
            for _ in 0..50 {
                if is_holding(keeper).await == wanted {
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            false
        }

        #[tokio::test]
        async fn the_computer_is_held_awake_until_it_is_let_go() {
            let awake = Awake::stay();
            let keeper = awake.keeper_id().expect("caffeinate is on every Mac");
            assert!(comes_to_be(true, keeper).await);
            drop(awake);
            assert!(comes_to_be(false, keeper).await);
        }
    }
}

/// Windows is told by a thread, and forgets it when that thread ends.
#[cfg(windows)]
mod system {
    use std::sync::mpsc::{channel, Sender};
    use std::thread;

    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
    const ES_CONTINUOUS: u32 = 0x8000_0000;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(flags: u32) -> u32;
    }

    /// For as long as this lives.
    pub struct Awake {
        _let_go: Sender<()>,
    }

    impl Awake {
        pub fn stay() -> Self {
            let (let_go, held) = channel::<()>();
            thread::spawn(move || {
                // SAFETY: takes a number and touches no memory of ours.
                unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
                let _ = held.recv(); // fails once `Awake` is gone
            });
            Self { _let_go: let_go }
        }
    }
}
