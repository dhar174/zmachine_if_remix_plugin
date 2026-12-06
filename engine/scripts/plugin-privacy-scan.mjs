const privateKey = /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/u;
const jwt = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/u;
const apiKey = /sk-[A-Za-z0-9_-]{20,}/u;
const storyOrDataFile = /\.(?:z[1-8]|blorb|blb|sav|sqlite|db)$/iu;
const tokenUrl = /https?:\/\/[^\s"'<>]+[?&](?:access_token|token|api_key|key)=[^\s"'<>]+/iu;
const slash = String.fromCharCode(92);

export function scanPluginPrivacy(files) {
  const matches = {
    private_key_markers: 0,
    jwt_shapes: 0,
    api_key_shapes: 0,
    local_user_paths: 0,
    story_or_data_filenames: 0,
    token_query_urls: 0,
  };
  for (const { path, content } of files) {
    const text = content.toString("utf8");
    if (privateKey.test(text)) matches.private_key_markers++;
    if (jwt.test(text)) matches.jwt_shapes++;
    if (apiKey.test(text)) matches.api_key_shapes++;
    if (text.toLowerCase().includes(slash + "users" + slash) || /\/(?:home|users)\//iu.test(text)) matches.local_user_paths++;
    if (storyOrDataFile.test(path)) matches.story_or_data_filenames++;
    if (tokenUrl.test(text)) matches.token_query_urls++;
  }
  return matches;
}
