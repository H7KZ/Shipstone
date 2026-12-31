// GitHub Action entry: inputs become the same command line the CLI takes. No shell is involved.
import { run } from './cli.mjs'

const input = (name) => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim()

const argv = [input('command')]
const directory = input('working-directory')
if (directory) argv.push('--root', directory)
argv.push(...input('args').split(/\r?\n/).map((l) => l.trim()).filter(Boolean))

try {
    process.exitCode = await run(argv)
} catch (error) {
    console.log(`::error::${error.message.replace(/[\r\n]+/g, ' ')}`)
    process.exitCode = 1
}
