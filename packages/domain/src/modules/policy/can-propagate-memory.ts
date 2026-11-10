/** ADR-0116: distributing to a destination never creates a new reader of any primary or intermediate source. */
export function canDistributeMemory(facts: {
  destinationReaders: readonly string[];
  sourceReaders: readonly (readonly string[])[];
}): boolean {
  return (
    facts.sourceReaders.length > 0 &&
    facts.destinationReaders.every((reader) => facts.sourceReaders.every((source) => source.includes(reader)))
  );
}

/** Missing current destination or any source fails closed, including a stale citation or cached result. */
export function canReadDerivedMemory(facts: {
  destinationReadable: boolean;
  sourceReadable: readonly boolean[];
  valid: boolean;
}): boolean {
  return (
    facts.valid && facts.destinationReadable && facts.sourceReadable.length > 0 && facts.sourceReadable.every(Boolean)
  );
}
