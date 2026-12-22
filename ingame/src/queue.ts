/** Runs a task after every task queued before it has finished. */
export type Queue = <T>(task: () => T | Promise<T>) => Promise<T>;

/**
 * Make a queue that runs one task at a time, in order.
 *
 * Any `ns` call made while an async one is pending kills the script, and that
 * includes `ns.print`. So a script needs one queue for all its `ns` calls, and
 * it has to outlive a connection: a call left over from the last one may still
 * be running. `ns.asleep` is exempt and doesn't need the queue.
 *
 * @returns The queue; a task that throws rejects its own promise only
 */
export function createQueue(): Queue {
    let last: Promise<unknown> = Promise.resolve();
    return (task) => {
        // Not called `run`: the game would charge us 1GB for `ns.run`.
        const result = last.then(task);
        last = result.catch(() => undefined);
        return result;
    };
}
