import { currentInstallation } from './current.ts'
import { tick } from './schedule.ts'

if (import.meta.main) await tick(currentInstallation())
