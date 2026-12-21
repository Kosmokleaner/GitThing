import assert from 'node:assert/strict';
import { test } from 'node:test';
import { remoteWebUrl } from '../src/shared/remoteweb.js';

test('remoteWebUrl turns git URLs into web pages', () => {
  const cases = [
    ['https://github.com/Kosmokleaner/GitThing.git', 'https://github.com/Kosmokleaner/GitThing'],
    ['https://github.com/Kosmokleaner/GitThing', 'https://github.com/Kosmokleaner/GitThing'],
    ['https://github.com/me/app.git/', 'https://github.com/me/app'],
    ['git@github.com:Kosmokleaner/GitThing.git', 'https://github.com/Kosmokleaner/GitThing'],
    // Self-hosted GitHub, GitLab subgroups, a port on the web server
    ['git@github.example.com:team/tools.git', 'https://github.example.com/team/tools'],
    ['git@gitlab.example.org:group/sub/project.git', 'https://gitlab.example.org/group/sub/project'],
    ['https://git.example.org:8443/team/repo.git', 'https://git.example.org:8443/team/repo'],
    ['http://intranet-git/team/repo', 'http://intranet-git/team/repo'],
    // SSH with a port: the port belongs to SSH, not to the web page
    ['ssh://git@github.example.com:2222/team/repo.git', 'https://github.example.com/team/repo'],
    ['ssh://host.example.com/srv/repo', 'https://host.example.com/srv/repo'],
    ['git://example.org/project.git', 'https://example.org/project'],
  ];
  for (const [url, web] of cases) assert.equal(remoteWebUrl(url), web, url);
});

test('remoteWebUrl drops a user name and token from the address', () => {
  assert.equal(remoteWebUrl('https://me:ghp_secret@github.com/me/app.git'), 'https://github.com/me/app');
  assert.equal(remoteWebUrl('https://oauth2@gitlab.example.org/a/b'), 'https://gitlab.example.org/a/b');
});

test('remoteWebUrl returns null for folders and unknown forms', () => {
  for (const url of ['C:\\repos\\app.git', 'C:/repos/app', 'D:\\Github\\x', '/srv/git/app.git', '../other', 'file:///srv/app.git', '\\\\server\\share\\repo', '', 'https://github.com/']) {
    assert.equal(remoteWebUrl(url), null, url);
  }
});
