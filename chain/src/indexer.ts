// The indexer's GraphQL API (version 4) of the network the application
// names: a query over HTTP, and a subscription over the
// `graphql-transport-ws` protocol the indexer speaks on its `/ws` path.
// Node's own WebSocket carries the subscription.

import type { Network } from './context.ts';
import { shownUrl } from './urls.ts';

type GraphQLError = { readonly message: string };
type GraphQLResponse<T> = { readonly data?: T; readonly errors?: readonly GraphQLError[] };

const GRAPHQL_TRANSPORT_WS = 'graphql-transport-ws';
const SUBSCRIPTION_ID = '1';
// How long a subscription may go without a message before it is abandoned.
const SUBSCRIPTION_IDLE_MS = 60_000;

const failure = (errors: readonly GraphQLError[]): Error => new Error(`indexer: ${errors.map(({ message }) => message).join('; ')}`);

export const queryIndexer = async <T>(network: Network, query: string, variables: Readonly<Record<string, unknown>> = {}): Promise<T> => {
  const response = await fetch(network.indexer, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`indexer: HTTP ${response.status}`);
  const { data, errors }: GraphQLResponse<T> = await response.json();
  if (errors !== undefined && errors.length > 0) throw failure(errors);
  if (data === undefined) throw new Error('indexer: a response without data');
  return data;
};

// Runs one subscription, handing each payload to `onNext` until it answers
// `true`: enough has been read. A stream the server completes first, a
// payload `onNext` cannot read, or a stream silent for a minute is a
// failure, so a reader never mistakes part of the data for all of it.
export const subscribeIndexer = <T>(network: Network, query: string, variables: Readonly<Record<string, unknown>>, onNext: (data: T) => boolean): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(network.indexerWS, GRAPHQL_TRANSPORT_WS);
    let isSettled = false;
    let idle: NodeJS.Timeout | undefined;
    const armIdle = (): void => {
      clearTimeout(idle);
      idle = setTimeout(() => settle(new Error(`indexer: the subscription was silent for ${SUBSCRIPTION_IDLE_MS / 1000} s`)), SUBSCRIPTION_IDLE_MS);
    };
    const settle = (error?: Error): void => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(idle);
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: SUBSCRIPTION_ID, type: 'complete' }));
      socket.close();
      if (error === undefined) resolve();
      else reject(error);
    };
    armIdle();
    socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'connection_init' })));
    socket.addEventListener('error', () => settle(new Error(`indexer: the subscription socket to ${shownUrl(network.indexerWS)} failed`)));
    socket.addEventListener('close', () => settle(new Error('indexer: the subscription socket closed early')));
    const onMessage = (data: unknown): void => {
      armIdle();
      const message = JSON.parse(String(data));
      switch (message.type) {
        case 'connection_ack':
          socket.send(JSON.stringify({ id: SUBSCRIPTION_ID, type: 'subscribe', payload: { query, variables } }));
          return;
        case 'ping':
          socket.send(JSON.stringify({ type: 'pong' }));
          return;
        case 'next': {
          const { data: payload, errors }: GraphQLResponse<T> = message.payload;
          if (errors !== undefined && errors.length > 0) settle(failure(errors));
          else if (payload !== undefined && onNext(payload)) settle();
          return;
        }
        case 'error':
          settle(failure(message.payload));
          return;
        case 'complete':
          settle(new Error('indexer: the subscription completed before the reader had what it needed'));
          return;
      }
    };
    socket.addEventListener('message', ({ data }) => {
      try {
        onMessage(data);
      } catch (error) {
        settle(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
