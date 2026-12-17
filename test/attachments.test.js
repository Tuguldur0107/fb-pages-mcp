import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanRefs, sniff, checkUpload, MAX_FILE_BYTES, MAX_ATTACHMENTS } from '../src/bot/attachments.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test('refs: only built-ins 1-11 and file ids, order kept, no repeats, capped', () => {
  assert.deepEqual(cleanRefs(['bizpro:11', 'bizpro:0', 'bizpro:12', 'file:3', 'file:0', 'file:-1', 'bizpro:11', ' file:4 ']), ['bizpro:11', 'file:3', 'file:4']);
  assert.deepEqual(cleanRefs('bizpro:2'), ['bizpro:2']);
  assert.deepEqual(cleanRefs(undefined), []);
  assert.equal(cleanRefs(Array.from({ length: 30 }, (_, i) => `file:${i + 1}`)).length, MAX_ATTACHMENTS);
});

test('uploads: the type comes from the bytes, names are cleaned, size is limited', () => {
  assert.equal(sniff(PNG).mime, 'image/png');
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])).mime, 'image/jpeg');
  assert.equal(sniff(Buffer.from('%PDF-1.7\n')).kind, 'file');
  assert.equal(sniff(Buffer.from('<svg onload=alert(1)>')), null);
  const ok = checkUpload(PNG, '../../Үнэ<b>.exe');
  assert.equal(ok.mime, 'image/png');
  assert.equal(ok.name, '....Үнэb.exe.png');
  assert.equal(ok.sha1.length, 40);
  assert.match(checkUpload(Buffer.from('<html>'), 'a.png').error, /PNG, JPG, GIF/);
  assert.match(checkUpload(Buffer.alloc(0), 'a.png').error, /хоосон/);
  assert.match(checkUpload(Buffer.concat([PNG, Buffer.alloc(MAX_FILE_BYTES)]), 'a.png').error, /MB/);
  assert.equal(checkUpload(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 'photo.JPEG').name, 'photo.JPEG');
});
