/**
 * Merkle tree over SHA-256 leaves with the duplicate-last-leaf rule (Bitcoin/RFC).
 * Leaves are 32-byte buffers (NOT hex strings). Caller supplies them in chainSeq order.
 */
import { sha256Bytes } from './crypto.js';

export function merkleRootHex(leavesHex: string[]): string {
  if (leavesHex.length === 0) throw new Error('empty leaves');
  let level: Buffer[] = leavesHex.map(hex => Buffer.from(hex, 'hex'));
  while (level.length > 1) {
    if (level.length % 2 === 1) level.push(level[level.length - 1]!);
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(sha256Bytes(Buffer.concat([level[i]!, level[i + 1]!])));
    }
    level = next;
  }
  return level[0]!.toString('hex');
}
