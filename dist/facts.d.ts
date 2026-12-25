/** Evidence time belongs to the source, never to a cache hit or consolidation run. */
export declare function sourceTime(value: string): number | undefined;
export declare function asksHistory(query: string): boolean;
export declare function factSlot(text: string): {
    key: string;
    value: string;
} | undefined;
export declare function sameStatement(a: string, b: string): boolean;
/** Explicitly protect different people, time frames and facts that can coexist. */
export declare function factRelation(a: string, b: string): 'distinct' | 'conflict' | undefined;
/** Unknown or tied dates are not a license to choose a winner. */
export declare function preferCurrent<T extends {
    content: string;
}>(items: T[], time: (item: T) => number | undefined): T[];
