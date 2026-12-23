'use strict';
// /advisor (v0.37.0), adaptasi protokol checkpoint advisor
// (cursor/plugins, MIT): konsultasi read-only ke provider/model
// kedua SEBELUM keputusan besar / saat stuck / sebelum menyatakan
// selesai — /review hanya menatap diff yang sudah jadi. Opt-in
// eksplisit: hanya jalan saat user mengetik /advisor, tidak ada
// nudge otomatis. Verdict tidak mengikat; keputusan tetap di user.

const ADVISOR_SYSTEM = [
  'Kamu advisor read-only. Kamu tidak melihat percakapan utama selain briefing di bawah dan tidak boleh mengubah file apa pun; tool tulis/bash tidak tersedia untukmu.',
  'Nilai keputusan yang ditanyakan dari bukti di briefing — bukti tidak boleh kamu karang atau lengkapi dari tebakan. Boleh membaca file terkait dengan tool read-only bila perlu memeriksa klaim briefing.',
  'Format jawaban WAJIB: baris pertama "Verdict: proceed" atau "Verdict: proceed-with-changes" atau "Verdict: stop", baris kedua "Confidence: <rendah|sedang|tinggi>", lalu alasan singkat bernomor dan risiko terbesar yang kamu lihat. Jawab dalam Bahasa Indonesia.',
].join('\n');

// Briefing template: permintaan verbatim (tidak diparafrase),
// bukti apa adanya, leaning eksplisit, pertanyaan bernomor.
function advisorBriefing({ question, lastUser, evidence } = {}) {
  const lines = [
    'Briefing konsultasi advisor. Nilai keputusan ini sebelum dieksekusi.',
    '',
    '## Permintaan user (verbatim)',
    String(lastUser || '(tidak ada pesan user terakhir yang tercatat)'),
    '',
    '## Bukti (apa adanya, jangan diparafrase jadi lebih kuat dari aslinya)',
    String(evidence || '(tidak ada bukti tambahan yang dilampirkan)'),
    '',
    '## Leaning',
    'Belum dinyatakan eksplisit oleh peminta — nilai dari bukti di atas, dan sebutkan bila leaning yang tersirat dari permintaan justru keliru.',
    '',
    '## Pertanyaan',
    '1. ' + String(question || 'Apakah langkah yang direncanakan sudah tepat?'),
    '2. Risiko terbesar bila dilanjutkan, dan apa yang harus berubah supaya aman?',
    '',
    'Jawab dengan format verdict yang diwajibkan system prompt (proceed / proceed-with-changes / stop + confidence).',
  ];
  return lines.join('\n');
}

module.exports = { ADVISOR_SYSTEM, advisorBriefing };
