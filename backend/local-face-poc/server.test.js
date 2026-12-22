'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('./server');
const { matchDescriptor } = require('./recognition');

const template = Array(128).fill(0);
const listen = app => new Promise(resolve => {
  const server = app.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
});
const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
function request(port, body, type = 'image/jpeg', employeeId = 'EMP001') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/verify/${employeeId}`, headers: { 'content-type': type, 'content-length': body.length } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('same descriptor matches and a distinct descriptor mismatches at the production threshold', () => {
  assert.equal(matchDescriptor(template, template).matched, true);
  const different = template.map((value, index) => index === 0 ? 1 : value);
  assert.equal(matchDescriptor(different, template).matched, false);
});

test('invalid image bytes are rejected without calling inference or returning descriptor data', async t => {
  let lookups = 0;
  const fakeFaceApi = { canvas: { loadImage: async () => { throw new Error('bad image'); } } };
  const app = createApp({ faceApi: fakeFaceApi, employeeCollection: { findOne: async () => { lookups++; return { faceDescriptor: template }; } } });
  const { server, port } = await listen(app);
  t.after(() => close(server));
  const result = await request(port, Buffer.from('not an image'.padEnd(64, 'x')));
  assert.equal(result.status, 400);
  assert.equal(lookups, 1);
  assert.equal(JSON.stringify(result.body).includes('faceDescriptor'), false);
});

test('unsupported content type is rejected', async t => {
  const app = createApp({ faceApi: {}, employeeCollection: {} });
  const { server, port } = await listen(app);
  t.after(() => close(server));
  const result = await request(port, Buffer.from('payload'), 'application/json');
  assert.equal(result.status, 415);
});

test('missing template is rejected without running inference', async t => {
  const app = createApp({ faceApi: {}, employeeCollection: { findOne: async () => null } });
  const { server, port } = await listen(app);
  t.after(() => close(server));
  const result = await request(port, Buffer.from('valid-looking-image'));
  assert.equal(result.status, 404);
});
