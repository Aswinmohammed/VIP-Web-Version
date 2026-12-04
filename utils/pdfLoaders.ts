export async function loadJsPDF() {
  const { jsPDF } = await import('jspdf');
  return jsPDF;
}

export async function loadHtml2Canvas() {
  const mod = await import('html2canvas');
  return mod.default;
}
