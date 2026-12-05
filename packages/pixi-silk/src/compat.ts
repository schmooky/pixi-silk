// Safari 14 and 15.0 to 15.3 lack Array.prototype.at and Object.hasOwn. The build target
// (es2022) does not polyfill them, so these helpers stand in.

/** Last element of a list, or undefined when it is empty. */
export function lastOf<T>(list: readonly T[]): T | undefined {
    return list[list.length - 1];
}

/** Whether `target` has `name` as its own property. */
export function hasOwn(target: object, name: PropertyKey): boolean {
    // biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn is missing before Safari 15.4
    return Object.prototype.hasOwnProperty.call(target, name);
}
