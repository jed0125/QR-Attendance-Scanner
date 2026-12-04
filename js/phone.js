export function formatGuardianPhone(raw) {
  if (raw === null || raw === undefined || raw === "") return "\u2014";

  const value = String(raw);
  let localNumber;
  if (/^639\d{9}$/.test(value)) {
    localNumber = `09${value.slice(3)}`;
  } else if (/^09\d{9}$/.test(value)) {
    localNumber = value;
  } else {
    return value;
  }

  return `${localNumber.slice(0, 4)} ${localNumber.slice(4, 7)} ${localNumber.slice(7)}`;
}
