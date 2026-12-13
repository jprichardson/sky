import { DIR_BASE, DIR_CODE, HEADLESS } from '#config'
import { installation } from './state.ts'

export const currentInstallation = () => installation(DIR_CODE, DIR_BASE, undefined, HEADLESS)
