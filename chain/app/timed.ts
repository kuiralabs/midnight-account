// Times one step of a script and prints it, as the repository's scripts report their runs.
export const timed = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
  const startedAt = performance.now();
  const result = await run();
  console.log(`${label}: ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);
  return result;
};
