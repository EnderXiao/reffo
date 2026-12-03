import {mkdir, readFile, writeFile} from 'node:fs/promises'

const mode = process.argv[2]
if (!['--write', '--check'].includes(mode)) throw new Error('用法：node shared/sync-resume-completion.mjs --write 或 --check')
for (const name of ['json-value', 'resume-completion']) {
  const source = await readFile(new URL(`./${name}.ts`, import.meta.url), 'utf8')
  const generated = `// 由 shared/sync-resume-completion.mjs 生成，请修改 shared/${name}.ts 后重新同步。\n` + source
  for (const target of [`../backend/src/shared/${name}.ts`, `../frontend/Taro/reffo-taro/src/shared/${name}.ts`]) {
    const file = new URL(target, import.meta.url)
    if (mode === '--write') {
      await mkdir(new URL('.', file), {recursive: true})
      await writeFile(file, generated)
    } else if (await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error }) !== generated) {
      console.error(`${target} 未同步，请运行 node shared/sync-resume-completion.mjs --write 并提交生成文件。`)
      process.exitCode = 1
    }
  }
}
