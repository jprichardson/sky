import { DIR_BASE, DIR_CODE } from '#config'
import { installation } from './state.ts'

export const currentInstallation = () => installation(DIR_CODE, DIR_BASE)
