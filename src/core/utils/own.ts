/** Whether `o` itself has the key. Records and tables are plain objects: a key such as `constructor` must not find what every object has. */
export const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)
