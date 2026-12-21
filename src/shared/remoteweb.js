// Turns a remote's git URL into the address of its web page, e.g.
// git@github.com:me/app.git -> https://github.com/me/app. This fits every host
// that uses the same path for git and the web: GitHub (also self-hosted),
// GitLab, Gitea, Forgejo, Bitbucket Cloud. Host aliases that only
// ~/.ssh/config knows can't be resolved.
//
// This module must stay free of Node.js and DOM APIs.

/**
 * @param {string} url a remote URL as `git remote -v` prints it
 * @returns {string | null} an http(s) address, or null (a folder on disk, or an unknown form)
 */
export function remoteWebUrl(url) {
  const s = String(url || '').trim();
  let scheme = 'https';
  let host;
  let path;
  let m;
  if ((m = /^(https?):\/\/(?:[^@/]*@)?([^/?#@]+)(\/[^?#]*)?/i.exec(s))) {
    // https://[user[:token]@]host[:port]/path: the user and token are dropped.
    [, scheme, host, path = ''] = m;
    scheme = scheme.toLowerCase();
  } else if ((m = /^(?:ssh|git|git\+ssh|ssh\+git):\/\/(?:[^@/]*@)?([^/:?#]+)(?::\d+)?(\/[^?#]*)?/i.exec(s))) {
    // ssh://[user@]host[:port]/path: the SSH port is not the web port, so it is dropped.
    [, host, path = ''] = m;
  } else if ((m = /^(?:[^@/\\:]+@)?([^/\\:]+):(?!\/\/)(.+)$/.exec(s)) && m[1].length > 1) {
    // [user@]host:path, the short SSH form. A single letter before ':' is a Windows drive.
    host = m[1];
    path = '/' + m[2].replace(/^\/+/, '');
  } else {
    return null;
  }
  path = path.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!path) return null;
  return `${scheme}://${host}${path}`;
}
