// #1340: credits as the screens write them. The API counts millicredits (1 credit = 1,000, ADR-0146).

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const fine = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** "9,995" credits from ten up; under ten, to the hundredth: "1.83", "0.01"; never "-0". */
export function formatCredits(millicredits: number): string {
  const credits = millicredits / 1_000;
  const text = (Math.abs(credits) < 10 ? fine : whole).format(credits);
  return text === "-0" ? "0" : text;
}

/** "1,830 credits", "1 credit". */
export const creditsText = (millicredits: number): string =>
  `${formatCredits(millicredits)} ${millicredits === 1_000 ? "credit" : "credits"}`;
