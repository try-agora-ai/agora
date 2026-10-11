// O que NÃO atravessa o conversor padrão do Temporal (JSON): devolve de propósito valores que não são
// objeto simples, para comparar com o que chega do outro lado.
class Money {
  readonly cents: number;
  constructor(cents: number) {
    this.cents = cents;
  }
  format(): string {
    return `$${(this.cents / 100).toFixed(2)}`;
  }
}

export async function serializationProbe(): Promise<Record<string, unknown>> {
  return {
    plain: { text: "ok", cost: 0.0000123, nested: [1, 2, 3] },
    date: new Date(0),
    set: new Set(["a", "b"]),
    map: new Map([["k", 1]]),
    classInstance: new Money(123),
    undefinedField: undefined,
    notANumber: Number.NaN,
  };
}
