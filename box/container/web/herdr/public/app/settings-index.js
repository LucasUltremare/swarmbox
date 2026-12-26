// What the search of Settings knows (app/settings-search.js): one line per setting, [section, title key, description key, host key, anchor].
// The title and description are the SAME keys the rows print (settings.js and the settings-*.js pages), so a result reads as its row
// does, in the interface language, and a jump finds the row by its host key (data-setting) or by that title. What a box only knows at
// run time (the themes, the agents, the shortcuts, the installed packages) is added by the search itself.

export const SETTINGS_INDEX = [
  ['box', 'settings.language_ui_title', 'settings.language_ui_desc'],
  ['box', 'settings.language_agent_title', 'settings.language_agent_desc'],
  ['box', 'settings.restore_sessions_title', 'settings.restore_sessions_desc'],
  ['box', 'settings.fold_idle_title', 'settings.fold_idle_desc'],
  ['box', 'settings.worktree_collision_title', 'settings.worktree_collision_desc'],
  ['box', 'settings.worktree_env_title', 'settings.worktree_env_desc'],
  ['box', 'settings.field_box_tz_title', 'settings.field_box_tz_desc', 'TZ'],
  ['box', 'settings.field_box_web_title', 'settings.field_box_web_desc', 'WEB'],
  ['box', 'settings.field_box_web_port_title', 'settings.field_box_web_port_desc', 'WEB_PORT'],
  ['box', 'settings.field_box_hostname_title', 'settings.field_box_hostname_desc', 'HOSTNAME'],

  ['appearance', 'settings.typography', ''],
  ['appearance', 'settings.line_height_title', 'settings.line_height_desc'],
  ['appearance', 'settings.cursor_style_title', 'settings.cursor_style_desc'],
  ['appearance', 'settings.cursor_blink_title', 'settings.cursor_blink_desc'],
  ['appearance', 'settings.scrollback_title', 'settings.scrollback_desc'],
  ['appearance', 'settings.tour_title', 'settings.tour_desc'],
  ['appearance', 'settings.reset_appearance', ''],

  ['agents', 'settings.field_box_agent_title', 'settings.field_box_agent_desc', 'AGENT'],
  ['agents', 'settings.field_box_yolo_title', 'settings.field_box_yolo_desc', 'YOLO'],
  ['agents', 'settings.field_box_with_title', 'settings.field_box_with_desc', 'WITH'],

  ['mcp', 'settings.mcp_find', ''],

  ['browser', 'settings.browser_mode_title', ''],
  ['browser', 'settings.browser_idle_title', 'settings.browser_idle_desc'],
  ['browser', 'settings.browser_keep_title', 'settings.browser_keep_desc'],
  ['browser', 'settings.field_box_browser_url_title', 'settings.field_box_browser_url_desc', 'BROWSER_URL'],

  ['sysop', 'settings.sysop_login_title', ''],
  ['sysop', 'settings.autonomy_policy', ''],
  ['sysop', 'settings.policy_full_auto_title', 'settings.policy_full_auto_desc'],
  ['sysop', 'settings.policy_auto_title', 'settings.policy_auto_desc'],
  ['sysop', 'settings.policy_confirm_risky_title', 'settings.policy_confirm_risky_desc'],
  ['sysop', 'settings.policy_confirm_all_title', 'settings.policy_confirm_all_desc'],
  ['sysop', 'settings.notifications', ''],
  ['sysop', 'settings.field_sysop_autoname_title', 'settings.field_sysop_autoname_desc'],
  ['sysop', 'settings.field_sysop_autocontext_title', 'settings.field_sysop_autocontext_desc'],
  ['sysop', 'settings.field_sysop_brain_title', 'settings.field_sysop_brain_desc'],
  ['sysop', 'settings.field_sysop_model_title', 'settings.field_sysop_model_desc'],
  ['sysop', 'settings.field_sysop_countdown_title', 'settings.field_sysop_countdown_desc'],
  ['sysop', 'settings.field_sysop_max_steps_title', 'settings.field_sysop_max_steps_desc'],
  ['sysop', 'settings.field_sysop_max_seconds_title', 'settings.field_sysop_max_seconds_desc'],
  ['sysop', 'settings.field_sysop_topic_title', 'settings.field_sysop_topic_desc'],
  ['sysop', 'settings.field_sysop_group_title', 'settings.field_sysop_group_desc'],

  ['voice', 'settings.voice_browser_group', ''],
  ['voice', 'settings.voice_box_title', ''],
  ['voice', 'settings.field_voice_model_title', 'settings.field_voice_model_desc'],
  ['voice', 'settings.field_voice_language_title', 'settings.field_voice_language_desc'],
  ['voice', 'settings.field_voice_vocabulary_title', 'settings.field_voice_vocabulary_desc'],
  ['voice', 'settings.field_voice_device_title', 'settings.field_voice_device_desc'],
  ['voice', 'settings.field_voice_topic_title', 'settings.field_voice_topic_desc'],

  ['models', 'settings.models_recommended_title', ''],
  ['models', 'settings.models_search_title', 'settings.models_search_desc'],
  ['models', 'settings.models_add_title', 'settings.models_add_desc'],
  ['models', 'settings.models_catalogue', ''],
  ['models', 'settings.models_headroom_title', 'settings.models_headroom_desc'],

  ['connections', 'settings.conn_index_github', 'settings.conn_github_off_desc', '', 'conn-github'],
  ['connections', 'settings.conn_repos', 'settings.conn_index_repos_desc', '', 'conn-repos'],
  ['connections', 'settings.conn_index_tailscale', 'settings.conn_ts_host_note', '', 'conn-tailscale'],
  ['connections', 'settings.ssh_identity', 'settings.ssh_key_desc', '', 'conn-ssh'],

  ['packages', 'settings.packages_find', ''],
  ['packages', 'settings.packages_popular', 'settings.packages_popular_sub'],
  ['packages', 'settings.packages_installed_title', ''],

  ['stacks', 'settings.stack_environment', ''],
  ['stacks', 'settings.stack_store', ''],
  ['stacks', 'settings.stack_projects', ''],

  ['containers', 'settings.containers_space', ''],
  ['containers', 'settings.containers_free_space', ''],
  ['containers', 'settings.containers_api_group', ''],

  ['storage', 'settings.storage_disk', ''],
  ['storage', 'settings.storage_clean', ''],

  ['system', 'settings.box_title', ''],
  ['system', 'settings.box_auto_check_title', 'settings.box_auto_check_desc'],
  ['system', 'settings.ssh_identity', 'settings.ssh_key_desc'],
];

// A section's own extra words (what people type that its rows do not say), per language
export const SECTION_WORDS = {
  box: 'settings.kw_box',
  appearance: 'settings.kw_appearance',
  shortcuts: 'settings.kw_shortcuts',
  agents: 'settings.kw_agents',
  mcp: 'settings.kw_mcp',
  browser: 'settings.kw_browser',
  sysop: 'settings.kw_sysop',
  voice: 'settings.kw_voice',
  models: 'settings.kw_models',
  connections: 'settings.kw_connections',
  packages: 'settings.kw_packages',
  stacks: 'settings.kw_stacks',
  containers: 'settings.kw_containers',
  storage: 'settings.kw_storage',
  system: 'settings.kw_system',
};
