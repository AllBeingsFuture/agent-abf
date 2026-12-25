// A Git hook or shell may export selectors that override the child's cwd.
// Retain user settings (including GIT_CEILING_DIRECTORIES) and authentication.
export function workspaceEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:GH_REPO|GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|NAMESPACE|SHALLOW_FILE|GRAFT_FILE|IMPLICIT_WORK_TREE|QUARANTINE_PATH))$/i.test(key))
      delete env[key]
  }
  return env
}
