import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const scripts = process.argv.slice(2).map(file => resolve(file))
if (!scripts.length) scripts.push(resolve('skills/sustainable-engineering/scripts/docs-context.mjs'))
const root = mkdtempSync(join(tmpdir(), 'context-scale-'))
try {
  for (const size of [1000, 5000, 20000]) {
    const document = Array.from({ length: size }, (_, index) => `## Section ${index}\n读写 state ${index}\n`).join('')
    writeFileSync(join(root, 'guide.md'), document)
    const docs = [0, size / 2, size - 1].map(index => `guide.md#section-${index}`)
    writeFileSync(join(root, 'map.json'), JSON.stringify({ version: 1, owners: [{ id: 'cli', paths: ['src/**'], docs }] }))
    const timings = scripts.map(() => [])
    let expected
    for (let round = 0; round < 5; round++) {
      for (let offset = 0; offset < scripts.length; offset++) {
        const index = (round + offset) % scripts.length
        const start = performance.now()
        const output = execFileSync(process.execPath, [scripts[index], '--manifest', 'map.json', '--context', 'src/main.go', '--json'], { cwd: root, encoding: 'utf8' })
        timings[index].push(performance.now() - start)
        const result = JSON.parse(output)
        assert.deepEqual(result.readList.map(item => item.path).sort(), docs.toSorted())
        expected ??= result
        assert.deepEqual(result, expected)
      }
    }
    const results = timings.map((samples, index) => {
      const sorted = samples.toSorted((left, right) => left - right).map(value => Number(value.toFixed(2)))
      return { script: scripts[index], medianMs: sorted[Math.floor(sorted.length / 2)], samplesMs: sorted }
    })
    console.log(JSON.stringify({ headings: size, bytes: Buffer.byteLength(document), results }))
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
