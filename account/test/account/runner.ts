// The compiled account run in process on compact-runtime 0.22, with no chain:
// the contract's constructor builds its first state, and each impure circuit
// runs against the current circuit context and hands back the next. It is the
// little the contract tests need from a simulator: deploy at an address and a
// block time, call circuits, read the ledger, change the private state, and
// name the contract calling the account, as `kernel.caller()` reads it.

import { type CircuitContext, type PublicAddress, type QueryContext, createCircuitContext, createConstructorContext } from '@midnight-ntwrk/compact-runtime';

// The impure circuits as a test calls them: the arguments only, the result awaited.
export type CircuitsOf<C> = {
  readonly [K in keyof C]: C[K] extends (context: never, ...args: infer A) => Promise<{ result: infer R }> ? (...args: A) => Promise<R> : never;
};

// What the runner needs of a compiled contract.
export type CompiledContract<PS, C> = {
  readonly impureCircuits: C;
  initialState(
    context: ReturnType<typeof createConstructorContext<PS>>,
    ...args: never[]
  ): Promise<{ currentPrivateState: PS; currentContractState: { data: unknown }; currentZswapLocalState: unknown }>;
};

// The coin public key the constructor context carries: the tests send no coin to it.
const COIN_PUBLIC_KEY = '00'.repeat(32);

export type RunnerOptions = {
  readonly contractAddress: string;
  // Block time the kernel observes, in seconds since the UNIX epoch.
  readonly time: number;
};

export class ContractRunner<PS, L, C> {
  readonly contractAddress: string;
  readonly circuits: { readonly impure: CircuitsOf<C> };
  #context: CircuitContext<PS>;
  readonly #ledgerOf: (state: unknown) => L;

  private constructor(contract: CompiledContract<PS, C>, context: CircuitContext<PS>, contractAddress: string, ledgerOf: (state: unknown) => L) {
    this.#context = context;
    this.#ledgerOf = ledgerOf;
    this.contractAddress = contractAddress;
    const impure = contract.impureCircuits as Record<string, (context: CircuitContext<PS>, ...args: unknown[]) => Promise<{ result: unknown; context: CircuitContext<PS> }>>;
    this.circuits = {
      impure: new Proxy({} as CircuitsOf<C>, {
        get: (_target, name) => {
          const circuit = impure[String(name)];
          if (circuit === undefined) return undefined;
          return async (...args: unknown[]) => {
            this.#beginTransaction();
            const { result, context: next } = await circuit(this.#context, ...args);
            this.#context = next;
            return result;
          };
        },
      }),
    };
  }

  // Runs the constructor with `args` and builds the first circuit context.
  static async create<PS, L, C>(
    contract: CompiledContract<PS, C>,
    privateState: PS,
    args: readonly unknown[],
    ledgerOf: (state: unknown) => L,
    { contractAddress, time }: RunnerOptions,
  ): Promise<ContractRunner<PS, L, C>> {
    const constructed = await contract.initialState(createConstructorContext(privateState, COIN_PUBLIC_KEY), ...(args as never[]));
    const context = createCircuitContext<PS>({
      circuitId: 'circuit',
      contractAddress,
      coinPublicKeyOrZswapState: constructed.currentZswapLocalState as never,
      contractState: constructed.currentContractState.data as never,
      privateState: constructed.currentPrivateState,
      time,
    });
    return new ContractRunner(contract, context, contractAddress, ledgerOf);
  }

  // Runs `call` with the ledger naming `caller` as the account's immediate
  // caller, as `kernel.caller()` reads it, then calls are top-level again.
  async calledBy<T>(caller: PublicAddress, call: () => Promise<T>): Promise<T> {
    this.#setCaller(caller);
    try {
      return await call();
    } finally {
      this.#setCaller(undefined);
    }
  }

  // Each call is a transaction of its own, as on chain: it starts from the
  // ledger state, the private state and the block (time and caller) the last
  // call left, with no effects of its own yet. compactc 0.37's kernel refuses
  // a nullifier or commitment the call's effects already hold, so effects
  // carried over from an earlier call would refuse a coin spent again.
  #beginTransaction(): void {
    const previous = this.#context.callContext;
    const fresh = createCircuitContext<PS>({
      circuitId: 'circuit',
      contractAddress: this.contractAddress,
      coinPublicKeyOrZswapState: COIN_PUBLIC_KEY,
      contractState: previous.currentQueryContext.state as never,
      privateState: previous.currentPrivateState as PS,
      time: previous.time,
    });
    fresh.callContext.currentQueryContext.block = previous.currentQueryContext.block;
    this.#context = fresh;
  }

  #setCaller(caller: PublicAddress | undefined): void {
    const name = (query: QueryContext): void => {
      const { caller: _previous, ...block } = query.block;
      query.block = caller === undefined ? block : { ...block, caller };
    };
    name(this.#context.callContext.currentQueryContext);
    const own = this.#context.queryContexts[this.contractAddress];
    if (own !== undefined && own !== this.#context.callContext.currentQueryContext) name(own);
  }

  async getPublicState(): Promise<L> {
    return this.#ledgerOf(this.#context.callContext.currentQueryContext.state.state);
  }

  async updatePrivateState(change: (previous: PS) => PS): Promise<void> {
    // The constructor always gives a private state, so the context holds one.
    this.#context.callContext.currentPrivateState = change(this.#context.callContext.currentPrivateState as PS);
  }
}
