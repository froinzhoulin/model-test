/** 极简终端日志，带颜色（无色时自动降级）。 */

const isTTY = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR

const wrap = (code: string, s: string) => (isTTY ? `\u001b[${code}m${s}\u001b[0m` : s)

export const color = {
  gray: (s: string) => wrap('90', s),
  dim: (s: string) => wrap('2', s),
  bold: (s: string) => wrap('1', s),
  red: (s: string) => wrap('31', s),
  green: (s: string) => wrap('32', s),
  yellow: (s: string) => wrap('33', s),
  blue: (s: string) => wrap('36', s),
  magenta: (s: string) => wrap('35', s),
}

export interface Logger {
  info(msg: string): void
  success(msg: string): void
  warn(msg: string): void
  error(msg: string): void
  step(msg: string): void
  plain(msg: string): void
}

export function createLogger(prefix = ''): Logger {
  const p = prefix ? `${prefix} ` : ''
  return {
    info: (m) => console.log(`${p}${color.gray(m)}`),
    success: (m) => console.log(`${p}${color.green(m)}`),
    warn: (m) => console.log(`${p}${color.yellow(m)}`),
    error: (m) => console.error(`${p}${color.red(m)}`),
    step: (m) => console.log(`${p}${m}`),
    plain: (m) => console.log(m),
  }
}
