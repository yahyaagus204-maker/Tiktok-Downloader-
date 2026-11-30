const express = require("express");
const cors = require("cors");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const app = express();

app.use(cors());

// =========================
// DETEKSI PLATFORM
// =========================

function detectPlatform(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length > 2048) {
    return null;
  }

  try {
    const parsed = new URL(rawUrl);

    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }

    const host = parsed.hostname.toLowerCase();

    const isTikTok =
      host === "tiktok.com" ||
      host.endsWith(".tiktok.com");

    const isInstagram =
      host === "instagram.com" ||
      host.endsWith(".instagram.com") ||
      host === "instagr.am" ||
      host.endsWith(".instagr.am");

    if (isTikTok) return "tiktok";
    if (isInstagram) return "instagram";

    return null;
  } catch {
    return null;
  }
}


// =========================
// FUNGSI YT-DLP
// =========================

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    execFile(
      "yt-dlp",
      ["--ignore-config", ...args],
      {
        timeout: 300000,
        maxBuffer: 20 * 1024 * 1024
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stderr = stderr;
          reject(err);
          return;
        }

        resolve({ stdout, stderr });
      }
    );
  });
}


// =========================
// HOME
// =========================

app.get("/", (req, res) => {
  res.send("🔥 TokSnap API active");
});


// =========================
// INFO / PREVIEW
// =========================

app.get("/info", async (req, res) => {
  const url = req.query.url;
  const platform = detectPlatform(url);

  if (!url) {
    return res.status(400).json({
      error: "URL kosong"
    });
  }

  if (!platform) {
    return res.status(400).json({
      error: "URL TikTok atau Instagram tidak valid"
    });
  }

  try {

    // =========================
    // PREVIEW TIKTOK
    // =========================

    if (platform === "tiktok") {
      const response = await fetch(
        `https://tikwm.com/api/?url=${encodeURIComponent(url)}`,
        {
          signal: AbortSignal.timeout(20000)
        }
      );

      if (!response.ok) {
        throw new Error("API TikWM tidak merespons");
      }

      const result = await response.json();
      const data = result?.data;

      if (!data) {
        return res.status(400).json({
          error: "Gagal mengambil informasi TikTok"
        });
      }

      return res.json({
        platform: "tiktok",
        title: data.title || "TikTok video",
        author: data.author?.unique_id || null,
        thumbnail: data.cover || null,
        images: data.images || [],
        isSlideshow: data.images?.length > 0
      });
    }


    // =========================
    // PREVIEW INSTAGRAM
    // =========================

    if (platform === "instagram") {
      const { stdout } = await runYtDlp([
        "--no-warnings",
        "--no-playlist",
        "--skip-download",
        "--dump-single-json",
        url
      ]);

      const data = JSON.parse(stdout);

      const images = Array.isArray(data.entries)
        ? data.entries
            .map(item => item.thumbnail)
            .filter(Boolean)
        : [];

      return res.json({
        platform: "instagram",
        title: data.title || data.description || "Instagram video",
        author:
          data.uploader ||
          data.creator ||
          data.channel ||
          null,
        thumbnail: data.thumbnail || images[0] || null,
        images: images,
        isSlideshow: images.length > 1
      });
    }

  } catch (err) {
    console.log("=== INFO ERROR ===");
    console.log(err.stderr || err.message);
    console.log("==================");

    return res.status(500).json({
      error: "Gagal mengambil informasi media",
      detail: (err.stderr || err.message || "Server error").slice(-1500)
    });
  }
});


// =========================
// DOWNLOAD MP4 / MP3
// =========================

app.get("/download", async (req, res) => {
  const url = req.query.url;
  const type = req.query.type || "mp4";
  const platform = detectPlatform(url);

  if (!url) {
    return res.status(400).json({
      error: "URL kosong"
    });
  }

  if (!platform) {
    return res.status(400).json({
      error: "URL TikTok atau Instagram tidak valid"
    });
  }

  if (!["mp4", "mp3"].includes(type)) {
    return res.status(400).json({
      error: "Format hanya mendukung MP4 dan MP3"
    });
  }

  let tempDir;

  try {

    // =========================
    // FOLDER SEMENTARA
    // =========================

    tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "toksnap-")
    );

    const outputTemplate = path.join(
      tempDir,
      "media.%(ext)s"
    );


    // =========================
    // SUSUN PERINTAH YT-DLP
    // =========================

    const args = [
      "--no-warnings",
      "--no-playlist",
      "-o",
      outputTemplate
    ];

    if (type === "mp3") {
      args.push(
        "-x",
        "--audio-format",
        "mp3",
        "--audio-quality",
        "0"
      );
    } else {
      args.push(
        "-f",
        "bestvideo*+bestaudio/best",
        "--merge-output-format",
        "mp4"
      );
    }

    args.push(url);


    // =========================
    // LOG DOWNLOAD
    // =========================

    console.log("");
    console.log("================================");
    console.log("TOKSNAP DOWNLOAD");
    console.log("PLATFORM:", platform);
    console.log("TYPE:", type);
    console.log("URL:", url);
    console.log("================================");


    // =========================
    // JALANKAN YT-DLP
    // =========================

    const result = await runYtDlp(args);

    console.log("=== YT-DLP STDOUT ===");
    console.log(result.stdout);

    console.log("=== YT-DLP STDERR ===");
    console.log(result.stderr);


    // =========================
    // CARI FILE HASIL
    // =========================

    const files = await fs.promises.readdir(tempDir);

    const extension = type === "mp3" ? ".mp3" : ".mp4";

    const outputFile = files.find(file =>
      file.toLowerCase().endsWith(extension)
    );

    if (!outputFile) {
      throw new Error(
        `File ${type.toUpperCase()} tidak ditemukan`
      );
    }

    const filePath = path.join(tempDir, outputFile);
    const downloadName =
      `${platform}_${Date.now()}.${type}`;


    // =========================
    // KIRIM FILE KE PENGGUNA
    // =========================

    res.download(filePath, downloadName, async (downloadErr) => {

      if (downloadErr) {
        console.log("=== FILE DOWNLOAD ERROR ===");
        console.log(downloadErr);
        console.log("============================");

        if (!res.headersSent) {
          res.status(500).json({
            error: "Gagal mengirim file"
          });
        }
      }

      // Hapus file sementara setelah selesai
      await fs.promises.rm(tempDir, {
        recursive: true,
        force: true
      }).catch(console.error);

    });

  } catch (err) {

    console.log("=== DOWNLOAD ERROR ===");
    console.log(err.stderr || err.message);
    console.log("======================");

    // Bersihkan folder jika proses gagal
    if (tempDir) {
      await fs.promises.rm(tempDir, {
        recursive: true,
        force: true
      }).catch(console.error);
    }

    if (!res.headersSent) {
      return res.status(500).json({
        error: "Download gagal",
        detail: (
          err.stderr ||
          err.message ||
          "Terjadi kesalahan pada server"
        ).slice(-1500)
      });
    }
  }
});


// =========================
// SERVER
// =========================

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log("TokSnap running on port " + PORT);
});
