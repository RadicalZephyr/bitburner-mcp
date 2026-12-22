/**
 * What the promise resolves to, or nothing if it takes too long.
 *
 * @param ms - How long it may take
 * @param promise - What to wait for
 * @returns Its value or `undefined`
 */
export async function within<T>(
    ms: number,
    promise: Promise<T>,
): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, ms, undefined);
    });
    try {
        return await Promise.race([promise, late]);
    } finally {
        clearTimeout(timer);
    }
}
