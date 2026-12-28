/** Run every case and retain failures for investigation after the suite. */
export function createSuite({ onResult = () => {} } = {}) {
  const results = [];
  return {
    async run(name, task) {
      const started = performance.now();
      let item;
      try {
        const value = await task();
        item = { name, status:'pass', seconds:(performance.now()-started)/1000, value };
      } catch (error) {
        item = { name, status:'fail', seconds:(performance.now()-started)/1000,
                 error:error instanceof Error ? error.message : String(error) };
      }
      results.push(item);
      onResult(item);
      return item.value;
    },
    summary() {
      return { ok:results.every(item => item.status === 'pass'),
               cases:[...results], failures:results.filter(item => item.status === 'fail') };
    },
  };
}

/** Attempt every script before failing, retaining each one's evidence. */
export async function runScriptBatch(scripts, task) {
  const suite = createSuite();
  for (const script of scripts) await suite.run(script.file, () => task(script));
  const report = suite.summary();
  if (!report.ok) {
    throw new Error(report.cases.map(item =>
      `${item.name}: ${item.status.toUpperCase()} ${item.status === 'pass' ? item.value : item.error}`).join('\n'));
  }
  return report.cases.map(item => item.value);
}

/** Run a command line's task: print its result lines, or its error and exit with 1. */
export async function runCommand(task) {
  try {
    for (const line of await task()) console.log(line);
  } catch (error) {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  }
}
