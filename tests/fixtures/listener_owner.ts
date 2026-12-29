const cli = Bun.spawn([process.execPath, ...process.argv.slice(2)], {
  stdin: 'ignore',
  stdout: 'inherit',
  stderr: 'inherit',
})
process.exit(await cli.exited)
