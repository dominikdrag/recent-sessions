// Runs the mod's own surface module (hooks/switcher.tsx) outside the app and
// prints the lines it draws, as JSON: [[{ text, color?, isDim, isBold }]].
// Reads { isOpen, props } on standard input.
//
// The module is TypeScript with JSX, so it is turned into JavaScript first.
// That needs the `typescript` package: installed where Node finds it, or its
// folder named in TYPESCRIPT_PATH.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require(process.env.TYPESCRIPT_PATH ?? 'typescript')
const hooks = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'hooks')
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'recent-sessions-preview-'))

for (const name of ['switcher.tsx', 'parse.ts']) {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(hooks, name), 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'h',
    },
  })
  fs.writeFileSync(
    path.join(out, name.replace(/\.tsx?$/, '.mjs')),
    outputText.replace("from './parse'", "from './parse.mjs'"),
  )
}

// What JSX compiles against: a plain node for each element.
globalThis.h = (type, props, ...children) => ({
  type,
  props: props ?? {},
  children: children.flat(Infinity),
})

const { default: Switcher } = await import(pathToFileURL(path.join(out, 'switcher.mjs')).href)
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const surface = {
  elements: { Box: 'Box', Text: 'Text' },
  state: { isOpen: input.isOpen, view: 'recent', project: null, offset: 0, hoverLine: -1, hoverPart: -1 },
  setState() {},
  onPointer: () => () => {},
  post() {},
}
const tree = Switcher(input.props, surface)
const lines = tree.children.map(row =>
  row.children.map(text => ({
    text: text.children.join(''),
    color: text.props.color,
    isDim: text.props.dimColor === true,
    isBold: text.props.bold === true,
  })),
)
fs.rmSync(out, { recursive: true, force: true })
process.stdout.write(JSON.stringify(lines))
