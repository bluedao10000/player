import assert from 'node:assert/strict'
import test from 'node:test'
import { Readable } from 'node:stream'
import { readRequestText } from '../src/request-body.ts'

test('decode UTF-8 after joining chunks; empty input is not overflow', async () => {
  const bytes = Buffer.from('图A')
  const stream = Readable.from([bytes.subarray(0, 1), bytes.subarray(1)])
  const response = { writeHead: () => assert.fail('unexpected HTTP error') }
  assert.equal(await readRequestText(stream, response, bytes.length), '图A')
  assert.equal(await readRequestText(Readable.from([]), response, 0), '')
})

test('counts split multibyte characters in bytes and writes JSON before exiting the iterator', async () => {
  const data = Buffer.from('[]' + ' '.repeat(4092) + '图')
  let written = false
  async function* read() {
    try {
      yield data.subarray(0, 4096)
      yield data.subarray(4096)
    } finally {
      assert.ok(written)
    }
  }
  const response = {
    writeHead(status, headers) {
      assert.equal(status, 413)
      assert.equal(headers['Content-Type'], 'application/json')
      return this
    },
    end(body) {
      assert.deepEqual(JSON.parse(body), { error: 'payload_too_large' })
      written = true
    },
  }
  assert.equal(await readRequestText(read(), response, 4096), null)
})
