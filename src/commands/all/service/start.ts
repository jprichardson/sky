import { enterService, failedService } from '#service/upgrade.ts'
import { exit } from '#shared/sys/mod.ts'

if (import.meta.main) {
  // TODO: figure out why this isn't called
  globalThis.addEventListener('beforeunload', (_event) => {
    console.log('Notebook service is exiting...')
  })

  try {
    await enterService()
    const { default: run } = await import('#service/run.ts')
    await run()
  } catch (err) {
    console.error(err)
    await failedService()
    exit(1)
  }
}
