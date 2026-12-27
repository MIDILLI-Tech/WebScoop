/** Text for comparing: "istanbul" finds "İstanbul", "ispanya" finds "İSPANYA" and "cafe" finds "Café". */
export function searchText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ı/g, 'i')
}
