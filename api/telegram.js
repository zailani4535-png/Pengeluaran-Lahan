
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ALLOWED_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

// Mengirim pesan ke Telegram
async function sendMessage(chatId, text, extra = {}) {
  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        ...extra
      })
    }
  );

  const result = await response.json();

  if (!response.ok || !result.ok) {
    throw new Error(`Telegram API: ${result.description || response.status}`);
  }
}

// Format tanggal Indonesia
function today() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Makassar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

// Membaca pengeluaran dari Supabase
async function getExpenses(month) {
  const start = month + "-01";
  const next = new Date(start + "T00:00:00+08:00");

  next.setMonth(next.getMonth() + 1);

  const end = new Date(next.getTime() - 86400000)
    .toISOString()
    .slice(0, 10);

  const url =
    `${SUPABASE_URL}/rest/v1/expenses` +
    `?date=gte.${start}&date=lte.${end}` +
    `&select=location,category,amount,date`;

  const response = await fetch(url, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`
    }
  });

  if (!response.ok) {
    throw new Error("Gagal membaca database");
  }

  return response.json();
}

// Fungsi utama Telegram Bot
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("Telegram bot aktif.");
  }

  try {
    if (!BOT_TOKEN || !SUPABASE_URL || !SUPABASE_KEY) {
      return res.status(500).send(
        "Environment variables belum lengkap."
      );
    }

    // MENANGANI TOMBOL KONFIRMASI / BATAL
    const callbackQuery = req.body?.callback_query;

    if (callbackQuery) {
      const callbackChatId = String(callbackQuery.message?.chat?.id || "");
      const callbackData = callbackQuery.data || "";

      if (!callbackChatId || callbackChatId !== String(ALLOWED_CHAT_ID)) {
        return res.status(200).send("Unauthorized");
      }

      await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callback_query_id: callbackQuery.id })
        }
      );

      // Hilangkan tombol setelah dipilih agar tidak bisa ditekan ulang.
      if (callbackQuery.message?.message_id) {
        await fetch(
          `https://api.telegram.org/bot${BOT_TOKEN}/editMessageReplyMarkup`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: callbackChatId,
              message_id: callbackQuery.message.message_id,
              reply_markup: { inline_keyboard: [] }
            })
          }
        );
      }

      if (callbackData.startsWith("confirm_delete:")) {
        const id = callbackData.slice("confirm_delete:".length);

        const deleteResponse = await fetch(
          `${SUPABASE_URL}/rest/v1/expenses?id=eq.${encodeURIComponent(id)}&select=id,date,location,category,amount`,
          {
            method: "DELETE",
            headers: {
              apikey: SUPABASE_KEY,
              Authorization: `Bearer ${SUPABASE_KEY}`,
              Prefer: "return=representation"
            }
          }
        );

        if (!deleteResponse.ok) {
          throw new Error("Gagal menghapus transaksi");
        }

        const deletedRows = await deleteResponse.json();

        if (deletedRows.length === 0) {
          await sendMessage(callbackChatId, "Transaksi tidak ditemukan atau sudah pernah dihapus.");
        } else {
          const item = deletedRows[0];
          await sendMessage(
            callbackChatId,
            `Transaksi berhasil dihapus!\nTanggal: ${item.date}\nLokasi: ${item.location}\nKategori: ${item.category}\nNominal: Rp${Number(item.amount).toLocaleString("id-ID")}`
          );
        }
      } else if (callbackData.startsWith("cancel_delete:")) {
        await sendMessage(callbackChatId, "Penghapusan dibatalkan. Data tetap tersimpan.");
      }

      return res.status(200).send("OK");
    }

    const message = req.body?.message;

    if (!message?.chat?.id || !message.text) {
      return res.status(200).send("OK");
    }

    const chatId = String(message.chat.id);
    const text = message.text.trim();

    // Mengambil Chat ID pertama kali
    if (!ALLOWED_CHAT_ID) {
      await sendMessage(
        chatId,
        `Chat ID Telegram kamu: <code>${chatId}</code>\n\n` +
        "Simpan ID ini di Vercel sebagai TELEGRAM_CHAT_ID."
      );

      return res.status(200).send("OK");
    }

    // Membatasi akses bot
    if (chatId !== String(ALLOWED_CHAT_ID)) {
      return res.status(200).send("Unauthorized");
    }

    // MENU START
    if (text === "/start") {
      await sendMessage(
        chatId,
        "Selamat datang di <b>Manajemen Pengeluaran Lahan</b>!\n\n" +
        "Perintah:\n" +
        "/tambah - Tambah pengeluaran\n" +
        "/laporan - Laporan bulan ini\n" +
        "/riwayat - Riwayat\n" +
        "/hapus KODE - Minta konfirmasi hapus\n" +
        "/hapus-lokasi NAMA - Cari berdasarkan lokasi\n" +
        "/hapus-tanggal DD/MM/YYYY - Cari berdasarkan tanggal\n" +
        "/hapus-kategori NAMA - Cari berdasarkan kategori\n" +
        "/lokasi - Daftar lokasi\n" +
        "/batal - Batalkan perintah"
      );
    }

    // TAMBAH PENGELUARAN
    else if (text.startsWith("/tambah")) {
      const parts = text
        .replace(/^\/tambah\s*/, "")
        .split("|")
        .map(x => x.trim());

      if (
        parts.length < 3 ||
        !parts[0] ||
        !parts[1] ||
        !parts[2]
      ) {
        await sendMessage(
          chatId,
          "Format tambah pengeluaran:\n\n" +
          "<code>/tambah Balawang | Makan | 50000 | Makan siang</code>\n\n" +
          "Urutan: Lokasi | Kategori | Nominal | Keterangan (opsional)."
        );
      } else {
        const amount = Number(
          parts[2].replace(/[^\d]/g, "")
        );

        if (!Number.isFinite(amount) || amount <= 0) {
          await sendMessage(
            chatId,
            "Nominal tidak valid. Coba lagi."
          );
        } else {
          const response = await fetch(
            `${SUPABASE_URL}/rest/v1/expenses`,
            {
              method: "POST",
              headers: {
                apikey: SUPABASE_KEY,
                Authorization: `Bearer ${SUPABASE_KEY}`,
                "Content-Type": "application/json",
                Prefer: "return=minimal"
              },
              body: JSON.stringify({
                location: parts[0].trim().toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase()),
                date: today(),
                category: parts[1],
                amount,
                notes: parts[3] || ""
              })
            }
          );

          if (!response.ok) {
            const errorDetail = await response.text();

            console.error("SUPABASE ERROR:", errorDetail);

            throw new Error(
              `Gagal menyimpan: ${response.status} - ${errorDetail}`
            );
          }

          await sendMessage(
            chatId,
            `Pengeluaran berhasil disimpan!\n\n` +
            `Lokasi: ${parts[0].trim().toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase())}\n` +
            `Kategori: ${parts[1]}\n` +
            `Nominal: Rp${amount.toLocaleString("id-ID")}\n` +
            `Tanggal: ${today()}`
          );
        }
      }
    }

    // CARI TRANSAKSI UNTUK DIHAPUS BERDASARKAN LOKASI / TANGGAL / KATEGORI
    else if (
      text.startsWith("/hapus-lokasi") ||
      text.startsWith("/hapus-tanggal-kategori") ||
      text.startsWith("/hapus-tanggal") ||
      text.startsWith("/hapus-kategori")
    ) {
      const parts = text.trim().split(/\s+/);
      const command = parts[0];
      const value = parts.slice(1).join(" ").trim();

      if (!value) {
        await sendMessage(
          chatId,
          "Format perintah:\n/hapus-lokasi Balawang\n/hapus-tanggal 12/12/2026\n/hapus-kategori Rokok\n/hapus-tanggal-kategori 12/12/2026 Rokok"
        );
      } else {
        let selectedDate = null;
        let category = null;
        let validSearch = true;

        if (command === "/hapus-tanggal" || command === "/hapus-tanggal-kategori") {
          const dateMatch = parts[1]?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);

          if (!dateMatch) {
            await sendMessage(chatId, "Format tanggal: /hapus-tanggal DD/MM/YYYY");
            validSearch = false;
          } else {
            selectedDate = `${dateMatch[3]}-${dateMatch[2].padStart(2, "0")}-${dateMatch[1].padStart(2, "0")}`;

            if (command === "/hapus-tanggal-kategori") {
              category = parts.slice(2).join(" ").trim();

              if (!category) {
                await sendMessage(chatId, "Format: /hapus-tanggal-kategori DD/MM/YYYY Kategori");
                validSearch = false;
              }
            }
          }
        }

        if (validSearch) {
          const checkResponse = await fetch(
            `${SUPABASE_URL}/rest/v1/expenses?select=id,date,location,category,amount`,
            {
              headers: {
                apikey: SUPABASE_KEY,
                Authorization: `Bearer ${SUPABASE_KEY}`
              }
            }
          );

          if (!checkResponse.ok) {
            throw new Error("Gagal memeriksa transaksi");
          }

          const allRows = await checkResponse.json();
          let matches = allRows;

          if (command === "/hapus-lokasi") {
            matches = allRows.filter(item =>
              item.location.trim().toLowerCase() === value.toLowerCase()
            );
          } else if (command === "/hapus-tanggal") {
            matches = allRows.filter(item => item.date === selectedDate);
          } else if (command === "/hapus-kategori") {
            matches = allRows.filter(item =>
              item.category.trim().toLowerCase() === value.toLowerCase()
            );
          } else if (command === "/hapus-tanggal-kategori") {
            matches = allRows.filter(item =>
              item.date === selectedDate &&
              item.category.trim().toLowerCase() === category.toLowerCase()
            );
          }

          if (matches.length === 0) {
            await sendMessage(chatId, "Tidak ada transaksi yang cocok.");
          } else {
            const result = matches.map((item, index) =>
              `${index + 1}. KODE: <code>${item.id}</code>\n` +
              `Tanggal: ${item.date}\n` +
              `Lokasi: ${item.location}\n` +
              `Kategori: ${item.category}\n` +
              `Nominal: Rp${Number(item.amount).toLocaleString("id-ID")}`
            ).join("\n\n");

            await sendMessage(
              chatId,
              `Ditemukan ${matches.length} transaksi:\n\n${result}\n\n` +
              "Untuk menghapus salah satu, kirim /hapus KODE."
            );
          }
        }
      }
    }

    // HAPUS TRANSAKSI DENGAN KONFIRMASI
    else if (text.startsWith("/hapus ")) {
      const code = text.split(/\s+/)[1]?.trim().toLowerCase();

      if (!code || !/^[0-9a-f]{8}$/.test(code)) {
        await sendMessage(chatId, "Format: /hapus KODE\nContoh: /hapus 88fb2088");
      } else {
        const checkResponse = await fetch(
          `${SUPABASE_URL}/rest/v1/expenses?select=id,date,location,category,amount`,
          {
            headers: {
              apikey: SUPABASE_KEY,
              Authorization: `Bearer ${SUPABASE_KEY}`
            }
          }
        );

        if (!checkResponse.ok) {
          throw new Error("Gagal memeriksa transaksi");
        }

        const allRows = await checkResponse.json();
        const matches = allRows.filter(item =>
          item.id.toLowerCase().startsWith(code)
        );

        if (matches.length === 0) {
          await sendMessage(chatId, "Kode transaksi tidak ditemukan.");
        } else if (matches.length > 1) {
          await sendMessage(chatId, "Kode tidak unik. Gunakan kode yang lebih lengkap.");
        } else {
          const item = matches[0];

          await sendMessage(
            chatId,
            `<b>Konfirmasi Penghapusan</b>\n\n` +
            `Tanggal: ${item.date}\n` +
            `Lokasi: ${item.location}\n` +
            `Kategori: ${item.category}\n` +
            `Nominal: Rp${Number(item.amount).toLocaleString("id-ID")}\n\n` +
            `Yakin ingin menghapus transaksi ini?`,
            {
              reply_markup: {
                inline_keyboard: [[
                  {
                    text: "✅ Ya, hapus",
                    callback_data: `confirm_delete:${item.id}`
                  },
                  {
                    text: "❌ Batal",
                    callback_data: `cancel_delete:${item.id}`
                  }
                ]]
              }
            }
          );
        }
      }
    }

    // RIWAYAT TRANSAKSI
    else if (text === "/riwayat") {
      const response = await fetch(
        `${SUPABASE_URL}/rest/v1/expenses?select=id,date,location,category,amount,notes,created_at&order=created_at.desc&limit=10`,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`
          }
        }
      );

      if (!response.ok) {
        throw new Error("Gagal membaca riwayat transaksi");
      }

      const rows = await response.json();

      if (rows.length === 0) {
        await sendMessage(chatId, "Belum ada transaksi.");
      } else {
        const history = rows.map((item, index) =>
          `${index + 1}. Kode: ${item.id.slice(0, 8)}\n` +
          `Tanggal: ${item.date}\n` +
          `Lokasi: ${item.location}\n` +
          `Kategori: ${item.category}\n` +
          `Nominal: Rp${Number(item.amount).toLocaleString("id-ID")}`
        ).join("\n\n");

        await sendMessage(
          chatId,
          `<b>10 TRANSAKSI TERAKHIR</b>\n\n${history}`
        );
      }
    }

    // LAPORAN BULANAN
    else if (text === "/laporan") {
      const month = today().slice(0, 7);
      const rows = await getExpenses(month);

      const total = rows.reduce(
        (sum, x) => sum + Number(x.amount),
        0
      );

      const report =
        `<b>LAPORAN ${month}</b>\n\n` +
        `Total: Rp${total.toLocaleString("id-ID")}\n` +
        `Jumlah transaksi: ${rows.length}`;

      await sendMessage(chatId, report);
    }

    // DAFTAR LOKASI
    else if (text === "/lokasi") {
      const rows = await getExpenses(today().slice(0, 7));

      const places = [
        ...new Set(rows.map(x => x.location))
      ].sort();

      await sendMessage(
        chatId,
        places.length
          ? "<b>Daftar lokasi bulan ini:</b>\n\n" +
            places.join("\n")
          : "Belum ada lokasi tercatat bulan ini."
      );
    }

    // BATAL
    else if (text === "/batal") {
      await sendMessage(
        chatId,
        "Untuk membatalkan penghapusan, tekan tombol Batal pada pesan konfirmasi."
      );
    }

    // TAMBAH PENGELUARAN DENGAN FORMAT TEKS BIASA
    else if (!text.startsWith("/")) {
      const lines = text
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

      const location = lines[0]
        .toLowerCase()
        .replace(/\b[a-z]/g, letter => letter.toUpperCase());

      let selectedDate = today();
      let expenseLines = lines.slice(1);

      if (expenseLines[0]?.toLowerCase().startsWith("tanggal:")) {
        const dateText = expenseLines.shift().split(":")[1].trim();
        const matchDate = dateText.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);

        if (!matchDate) {
          await sendMessage(chatId, "Format tanggal salah. Gunakan DD/MM/YYYY.");
          return res.status(200).send("OK");
        }

        selectedDate = `${matchDate[3]}-${matchDate[2].padStart(2, "0")}-${matchDate[1].padStart(2, "0")}`;
      }

      const entries = expenseLines.map(line => {
        const match = line.match(/^(.+?)\s+(\d+)(?:\s+(.+))?$/);

        if (!match) return null;

        return {
          location,
          date: selectedDate,
          category: match[1].trim(),
          amount: Number(match[2]) * 1000,
          notes: match[3] || ""
        };
      });

      if (
        !location ||
        entries.length === 0 ||
        entries.some(entry => !entry || entry.amount <= 0)
      ) {
        await sendMessage(
          chatId,
          "Format belum sesuai.\n\nContoh:\nBalawang\nRokok 30\nMakan 50\nMinyak 90"
        );
      } else {
        const response = await fetch(
          `${SUPABASE_URL}/rest/v1/expenses`,
          {
            method: "POST",
            headers: {
              apikey: SUPABASE_KEY,
              Authorization: `Bearer ${SUPABASE_KEY}`,
              "Content-Type": "application/json",
              Prefer: "return=minimal"
            },
            body: JSON.stringify(entries)
          }
        );

        if (!response.ok) {
          const errorDetail = await response.text();
          console.error("SUPABASE ERROR:", errorDetail);
          throw new Error(`Gagal menyimpan: ${response.status}`);
        }

        const total = entries.reduce(
          (sum, entry) => sum + entry.amount, 0
        );

        await sendMessage(
          chatId,
          `Pengeluaran berhasil disimpan!\n\nLokasi: ${location}\n\n` +
          entries.map(entry =>
            `${entry.category}: Rp${entry.amount.toLocaleString("id-ID")}`
          ).join("\n") +
          `\n\nTOTAL: Rp${total.toLocaleString("id-ID")}`
        );
      }
    } else {
      await sendMessage(
        chatId,
        "Perintah tidak dikenal. Ketik /start untuk melihat bantuan."
      );
    }

    return res.status(200).send("OK");

  } catch (error) {
    console.error(error);

    return res.status(500).send("Terjadi kesalahan.");
  }
}
