mod bitbucket;
mod error;
mod git;
mod shell_env;

use bitbucket::BbState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    shell_env::fix_path_env();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(BbState::new())
        .invoke_handler(tauri::generate_handler![
            // git
            git::commands::git_version,
            git::commands::launch_paths,
            git::commands::repo_open,
            git::commands::repo_log,
            git::commands::repo_status,
            git::commands::repo_refs,
            git::commands::diff_working,
            git::commands::commit_detail,
            git::commands::diff_commit_file,
            git::commands::stage_paths,
            git::commands::unstage_paths,
            git::commands::discard_paths,
            git::commands::apply_patch,
            git::commands::commit,
            git::commands::last_commit_message,
            git::commands::checkout,
            git::commands::create_branch,
            git::commands::delete_branch,
            git::commands::rename_branch,
            git::commands::history_action,
            git::commands::create_tag,
            git::commands::delete_tag,
            git::commands::flow_config,
            git::commands::flow_save,
            git::commands::flow_start,
            git::commands::flow_finish_local,
            git::commands::stash_action,
            git::commands::operation_control,
            git::commands::resolve_conflict,
            git::commands::git_fetch,
            git::commands::git_pull,
            git::commands::git_push,
            git::commands::git_delete_remote_branch,
            git::commands::git_push_refs,
            git::commands::git_delete_remote_tag,
            git::commands::git_clone,
            // bitbucket cloud
            bitbucket::bb_account,
            bitbucket::bb_sign_in,
            bitbucket::bb_oauth_available,
            bitbucket::bb_oauth_sign_in,
            bitbucket::bb_oauth_cancel,
            bitbucket::bb_sign_out,
            bitbucket::bb_workspaces,
            bitbucket::bb_repositories,
            bitbucket::bb_repository,
            bitbucket::bb_pull_requests,
            bitbucket::bb_pull_request,
            bitbucket::bb_pr_diff,
            bitbucket::bb_pr_diffstat,
            bitbucket::bb_pr_comments,
            bitbucket::bb_pr_statuses,
            bitbucket::bb_pr_comment,
            bitbucket::bb_pr_delete_comment,
            bitbucket::bb_pr_review,
            bitbucket::bb_pr_merge,
            bitbucket::bb_pr_decline,
            bitbucket::bb_pr_create,
            bitbucket::bb_default_reviewers,
            bitbucket::bb_branching_model,
            bitbucket::bb_commit_statuses,
            bitbucket::bb_pipelines,
            bitbucket::bb_pipeline,
            bitbucket::bb_pipeline_steps,
            bitbucket::bb_step_log,
            bitbucket::bb_run_pipeline,
            bitbucket::bb_stop_pipeline,
        ])
        .run(tauri::generate_context!())
        .expect("error while running gitterminal");
}
