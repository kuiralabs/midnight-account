// Conversions between the library's values and the Compact runtime's.

import { type JubjubPoint, type Secp256k1Point, constructJubjubPoint } from '@midnight-ntwrk/compact-runtime';
import type { HeldCoin, Point } from '../../src/index.ts';

// A `QualifiedShieldedCoinInfo` as the runtime passes it.
export type RuntimeCoin = { readonly nonce: Uint8Array; readonly color: Uint8Array; readonly value: bigint; readonly mt_index: bigint };

export const toRuntimePoint = (point: Point): JubjubPoint => constructJubjubPoint(point.x, point.y);

export const toRuntimeSecp256k1 = (point: Point): Secp256k1Point => ({ x: point.x, y: point.y, identity: false });

export const toRuntimeCoin = (coin: HeldCoin): RuntimeCoin => ({ nonce: coin.nonce, color: coin.color, value: coin.value, mt_index: coin.mtIndex });
