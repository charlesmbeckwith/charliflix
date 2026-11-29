'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

test('the actual container health command sends the trusted Host to its loopback probe', async t => {
  const dockerfile = await fs.readFile(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  const command = dockerfile.match(/CMD node -e "([^"\r\n]+)"/);
  assert(command, 'Dockerfile must contain its Node health probe');
  const expectedHost = 'charliflix.example';
  let receivedHost;
  const server = http.createServer((request, response) => {
    receivedHost = request.headers.host;
    response.writeHead(request.url === '/api/health' && receivedHost === expectedHost ? 200 : 403);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  await promisify(execFile)(process.execPath, ['-e', command[1]], {
    env: { ...process.env, CHANNEL_ROOM_PUBLIC_ORIGIN: `https://${expectedHost}`, CHANNEL_ROOM_PORT: String(server.address().port) },
    timeout: 10000,
    windowsHide: true,
  });
  assert.equal(receivedHost, expectedHost);
});
