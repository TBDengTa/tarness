import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseStorageCategory } from '../src/storage-ipc-shared.js'

test('本地存储 IPC 只接受三类白名单目录', () => {
  assert.equal(parseStorageCategory('chatHistory'), 'chatHistory')
  assert.equal(parseStorageCategory('downloads'), 'downloads')
  assert.equal(parseStorageCategory('canvasProjects'), 'canvasProjects')
  assert.equal(parseStorageCategory('providerSecrets'), undefined)
  assert.equal(parseStorageCategory(undefined), undefined)
  assert.equal(parseStorageCategory('__proto__'), undefined)
})