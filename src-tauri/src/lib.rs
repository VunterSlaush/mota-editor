//! Shell crate (Frameworks & Drivers layer) — wires Tauri to the
//! `agent-core` domain. Contains only glue: command handlers, the
//! process runner, and workspace persistence.

mod acp_session;
mod agent_discovery;
mod app_badge;
mod billing_log;
mod boundary_suggest;
mod checkpoint;
mod command_discovery;
mod commands;
mod extension_discovery;
mod extension_host;
mod fs_confine;
mod git;
mod history_file;
mod mcp_probe;
mod other_computers;
mod phone_alerts;
mod phone_files;
mod phone_folders;
mod project_files;
mod project_text;
mod provider_probe;
#[cfg(target_os = "macos")]
mod quit_menu;
mod remote_book;
mod remote_session;
mod runner;
mod session_index;
mod shell_env;
mod shell_history;
mod shell_session;
mod sign_in;
mod stay_awake;
mod terminal;
mod windows_notifications;
mod workspace_file;
mod worktree;

use acp_session::AcpSessions;
use commands::RunningTurns;
use extension_host::ExtensionHost;
use remote_session::RemoteSession;
use shell_session::ShellSessions;
use tauri::utils::config::BackgroundThrottlingPolicy;

/// The app is local, and no page from elsewhere may take a window over:
/// links from an agent open in the system browser instead.
fn stays_in_app(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "tauri" | "asset" | "about")
        || matches!(
            url.host_str(),
            Some("localhost") | Some("tauri.localhost") | Some("asset.localhost")
        )
}

pub fn run() {
    // Before anything resolves a program name: a Finder-launched macOS
    // app would otherwise search launchd's bare PATH and conclude the
    // user's agent CLIs aren't installed.
    shell_env::import_login_shell_env();

    let builder = remote_view::with_pages(tauri::Builder::default());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(quit_menu::build).on_menu_event(quit_menu::on_event);
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // The window is built here rather than in tauri.conf.json so a
        // navigation guard can be attached.
        .setup(|app| {
            let main = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .title("Mota Editor")
                .inner_size(1100.0, 750.0)
                .min_inner_size(640.0, 480.0)
                // The core runs in this page, agents and paired phones
                // included, and is needed most when nobody looks at it.
                // macOS would freeze it a few minutes after it is hidden.
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .on_navigation(stays_in_app)
                .build()?;
            let app = app.handle().clone();
            windows_notifications::introduce(&app);
            main.on_window_event(move |event| {
                if let tauri::WindowEvent::Destroyed = event {
                    other_computers::close_with_main(&app);
                }
            });
            Ok(())
        })
        .manage(RunningTurns::default())
        .manage(AcpSessions::default())
        .manage(worktree::Provisioning::default())
        .manage(ShellSessions::default())
        .manage(ExtensionHost::default())
        .manage(RemoteSession::default())
        .invoke_handler(tauri::generate_handler![
            commands::start_turn,
            commands::warm_session,
            commands::list_agent_sessions,
            commands::load_agent_session,
            commands::read_plan_file,
            commands::cancel_turn,
            commands::respond_permission,
            commands::respond_question,
            commands::respond_link,
            commands::cancel_subagent,
            commands::rewind_session,
            commands::end_session,
            commands::get_terminal_output,
            commands::list_custom_commands,
            commands::list_subagents,
            app_badge::set_app_badge,
            windows_notifications::show_windows_notification,
            commands::open_external,
            commands::open_extensions_dir,
            commands::open_path,
            commands::open_path_with,
            commands::reveal_path,
            project_text::read_project_text,
            project_text::write_project_text,
            commands::save_pasted_image,
            provider_probe::probe_provider,
            boundary_suggest::suggest_boundaries,
            sign_in::open_provider_login,
            git::git_status,
            git::git_log,
            git::git_remote_url,
            git::git_current_branch,
            project_files::list_folder_files,
            git::git_diff,
            git::git_stage,
            git::git_unstage,
            git::git_stage_all,
            git::git_unstage_all,
            git::git_discard,
            git::git_discard_all,
            git::git_commit,
            git::git_branches,
            git::git_upstream,
            git::git_checkout,
            git::git_push,
            git::git_pull,
            git::git_fetch,
            git::git_worktree_list,
            git::git_worktree_add,
            git::git_worktree_remove,
            git::git_worktree_prune,
            git::git_branches_merged,
            checkpoint::checkpoint_create,
            checkpoint::checkpoint_preview,
            checkpoint::checkpoint_restore,
            worktree::worktree_provision,
            worktree::worktree_unprovision,
            worktree::worktree_supports_cow,
            worktree::worktree_disk_usage,
            worktree::worktree_folder_candidates,
            shell_history::shell_history,
            shell_session::shell_open,
            shell_session::shell_write,
            shell_session::shell_resize,
            shell_session::shell_close,
            shell_session::shell_close_project,
            commands::load_workspace,
            commands::save_workspace,
            history_file::save_session,
            history_file::list_sessions,
            history_file::session_keywords,
            history_file::load_session,
            history_file::delete_session,
            history_file::list_session_stats,
            billing_log::read_billed_usage,
            session_index::list_external_sessions,
            mcp_probe::probe_mcp_server,
            extension_host::extensions_list,
            extension_host::extension_enable,
            extension_host::extension_disable,
            extension_host::extension_invoke_command,
            extension_host::extension_panel_load,
            extension_host::extension_panel_action,
            extension_host::extension_publish_event,
            extension_host::extension_respond,
            extension_host::extension_read_log,
            remote_session::remote_start,
            remote_session::remote_stop,
            remote_session::remote_show_code,
            remote_session::remote_hide_code,
            remote_session::remote_accept_phone,
            remote_session::remote_decline_phone,
            remote_session::remote_forget_phone,
            remote_session::remote_send,
            remote_session::remote_save_file,
            remote_session::remote_read_file,
            remote_session::remote_list_folder,
            remote_session::remote_create_folder,
            remote_session::remote_send_alert,
            other_computers::open_other_computers,
            remote_view::commands::computers_known,
            remote_view::commands::computers_pair,
            remote_view::commands::computers_follow,
            remote_view::commands::computers_say,
            remote_view::commands::computers_wake,
            remote_view::commands::computers_forget,
            remote_view::pages::can_show_pages,
            remote_view::pages::give_page_part,
        ])
        .build(tauri::generate_context!())
        .expect("error while running mota-editor")
        .run(|app, event| {
            // End what was started on the way out. `kill_on_drop` is the
            // fallback, but drops are not guaranteed at process exit — an
            // explicit shutdown is.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<AcpSessions>().shutdown_all();
                app.state::<ExtensionHost>().shutdown_all();
                // The user's terminals too — a shell tree survives the
                // window closing unless it is felled deliberately.
                app.state::<ShellSessions>().kill_all();
                // So that a phone hears it now, not by waiting in vain.
                app.state::<RemoteSession>().hang_up_on_exit();
                // Last, so that the agents had until now to leave by
                // themselves.
                tauri::async_runtime::block_on(runner::end_those_leaving());
            }
        });
}
