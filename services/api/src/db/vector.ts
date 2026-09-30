/** pgvector text format: `[0.1,0.2,...]`. Non-finite values are rejected by Postgres anyway. */
export function toVectorLiteral(values: readonly number[]): string {
  for (const value of values) {
    if (!Number.isFinite(value)) throw new Error('embedding contains a non-finite value')
  }
  return `[${values.join(',')}]`
}

export function fromVectorLiteral(literal: string): number[] {
  const body = literal.trim().replace(/^\[/, '').replace(/\]$/, '')
  return body === '' ? [] : body.split(',').map(Number)
}
