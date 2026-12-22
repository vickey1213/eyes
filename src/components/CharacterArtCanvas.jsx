import { useEffect, useRef, useState } from "react";
import videoSrc from "../assets/her_eyes.mp4";

const COLS = 110;
const FONT_SIZE = 11;
const FRAME_INTERVAL = 1000 / 30;
const INTRO_SECONDS = 5;
const BACKGROUND = "#050514";
const INK = "#f0dccd";
const RAMP = " .:-=+*#%@";

function grayscale(red, green, blue) {
  return 0.299 * red + 0.587 * green + 0.114 * blue;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentile(sortedValues, fraction) {
  return sortedValues[Math.floor((sortedValues.length - 1) * fraction)];
}

function seekTo(video, time) {
  if (Math.abs(video.currentTime - time) < 0.001) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      video.removeEventListener("seeked", onSeeked);
      reject(new Error("Timed out while analyzing the video."));
    }, 10000);

    const onSeeked = () => {
      window.clearTimeout(timeout);
      resolve();
    };

    video.addEventListener("seeked", onSeeked, { once: true });
    video.currentTime = time;
  });
}

function makeSampleTimes(duration) {
  const count = Math.max(1, Math.min(120, Math.ceil((duration * 30) / 20)));
  return Array.from({ length: count }, (_, index) =>
    Math.min((duration * index) / count, Math.max(0, duration - 0.001)),
  );
}

async function analyzeVideo(video, isDisposed) {
  const sampleTimes = makeSampleTimes(video.duration);
  const sourceCanvas = document.createElement("canvas");
  sourceCanvas.width = video.videoWidth;
  sourceCanvas.height = video.videoHeight;
  const sourceContext = sourceCanvas.getContext("2d", {
    willReadFrequently: true,
  });

  if (!sourceContext) {
    throw new Error("Could not initialize video analysis.");
  }

  let x0 = video.videoWidth;
  let y0 = video.videoHeight;
  let x1 = 0;
  let y1 = 0;

  for (const time of sampleTimes) {
    if (isDisposed()) return null;
    await seekTo(video, time);
    sourceContext.drawImage(video, 0, 0);
    const { data } = sourceContext.getImageData(
      0,
      0,
      video.videoWidth,
      video.videoHeight,
    );

    for (let y = 0; y < video.videoHeight; y += 1) {
      for (let x = 0; x < video.videoWidth; x += 1) {
        const offset = (y * video.videoWidth + x) * 4;
        if (grayscale(data[offset], data[offset + 1], data[offset + 2]) > 12) {
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x + 1);
          y1 = Math.max(y1, y + 1);
        }
      }
    }
  }

  if (x1 <= x0 || y1 <= y0) {
    throw new Error("No visible content was found in the video.");
  }

  const rows = Math.max(
    1,
    Math.floor((COLS * (y1 - y0)) / (x1 - x0) * 0.5),
  );
  const frameCanvas = document.createElement("canvas");
  frameCanvas.width = COLS;
  frameCanvas.height = rows;
  const frameContext = frameCanvas.getContext("2d", {
    willReadFrequently: true,
  });

  if (!frameContext) {
    throw new Error("Could not initialize ASCII frame processing.");
  }

  const samples = [];
  const brightnesses = [];

  for (const time of sampleTimes) {
    if (isDisposed()) return null;
    await seekTo(video, time);
    frameContext.drawImage(
      video,
      x0,
      y0,
      x1 - x0,
      y1 - y0,
      0,
      0,
      COLS,
      rows,
    );

    const { data } = frameContext.getImageData(0, 0, COLS, rows);
    const values = new Uint8Array(COLS * rows);
    let total = 0;

    for (let index = 0; index < values.length; index += 1) {
      const offset = index * 4;
      const value = Math.round(
        grayscale(data[offset], data[offset + 1], data[offset + 2]),
      );
      values[index] = value;
      total += value;
    }

    samples.push(values);
    brightnesses.push(total / values.length);
  }

  const blackoutThreshold = median(brightnesses) * 0.4;
  const visibleSamples = samples.filter(
    (_, index) => brightnesses[index] >= blackoutThreshold,
  );
  const contrastValues = visibleSamples.flatMap((values) => Array.from(values));

  if (contrastValues.length === 0) {
    throw new Error("No non-black video frames were found.");
  }

  contrastValues.sort((left, right) => left - right);

  return {
    x0,
    y0,
    width: x1 - x0,
    height: y1 - y0,
    rows,
    blackoutThreshold,
    low: percentile(contrastValues, 0.02),
    high: percentile(contrastValues, 0.98),
  };
}

function seededRandom(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export default function CharacterArtCanvas() {
  const canvasRef = useRef(null);
  const videoRef = useRef(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    const context = canvas?.getContext("2d");
    let disposed = false;
    let animationId = 0;
    let analysis = null;
    let frameContext = null;
    let lastFrame = null;
    let frameValues = null;
    let spareValues = null;
    let rowCharacters = null;
    let appear = null;
    let startTime = 0;
    let lastRenderTime = 0;
    let cellWidth = 0;
    let cellHeight = 0;
    let keepVideoPlaying = false;

    if (!canvas || !video || !context) {
      setError("Canvas rendering is unavailable.");
      return undefined;
    }

    const resizeCanvas = () => {
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(window.innerWidth * pixelRatio);
      const height = Math.round(window.innerHeight * pixelRatio);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    };

    const render = (now) => {
      if (disposed) return;
      if (
        !analysis ||
        !frameContext ||
        !appear ||
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
      ) {
        animationId = requestAnimationFrame(render);
        return;
      }

      if (now - lastRenderTime < FRAME_INTERVAL) {
        animationId = requestAnimationFrame(render);
        return;
      }
      lastRenderTime = now;

      if (!startTime) startTime = now;

      frameContext.drawImage(
        video,
        analysis.x0,
        analysis.y0,
        analysis.width,
        analysis.height,
        0,
        0,
        COLS,
        analysis.rows,
      );
      const { data } = frameContext.getImageData(
        0,
        0,
        COLS,
        analysis.rows,
      );
      const values = frameValues;
      let total = 0;
      const contrastRange = Math.max(analysis.high - analysis.low, 1);

      for (let index = 0; index < values.length; index += 1) {
        const offset = index * 4;
        const gray = grayscale(data[offset], data[offset + 1], data[offset + 2]);
        total += gray;
        values[index] = Math.floor(
          Math.max(
            0,
            Math.min(1, (gray - analysis.low) / contrastRange),
          ) * (RAMP.length - 1),
        );
      }

      const frame =
        total / values.length < analysis.blackoutThreshold && lastFrame
          ? lastFrame
          : values;
      if (frame === values) {
        lastFrame = values;
        frameValues = spareValues;
        spareValues = values;
      }

      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.fillStyle = BACKGROUND;
      context.fillRect(0, 0, viewportWidth, viewportHeight);

      const scale = Math.min(
        viewportWidth / (COLS * cellWidth),
        viewportHeight / (analysis.rows * cellHeight),
      );
      const left = (viewportWidth - COLS * cellWidth * scale) / 2;
      const top = (viewportHeight - analysis.rows * cellHeight * scale) / 2;
      context.translate(left, top);
      context.scale(scale, scale);
      context.font = `${FONT_SIZE}px Consolas, Menlo, monospace`;
      context.textBaseline = "top";
      context.fillStyle = INK;

      const reveal = Math.min(1, (now - startTime) / 1000 / INTRO_SECONDS);
      for (let row = 0; row < analysis.rows; row += 1) {
        const characters = rowCharacters[row];
        let hasInk = false;
        for (let column = 0; column < COLS; column += 1) {
          const index = row * COLS + column;
          const character = frame[index];

          if (character > 0 && appear[index] <= reveal) {
            characters[column] = RAMP[character];
            hasInk = true;
          } else {
            characters[column] = " ";
          }
        }

        if (hasInk) {
          context.fillText(characters.join(""), 0, row * cellHeight);
        }
      }

      animationId = requestAnimationFrame(render);
    };

    const resumeVideo = () => {
      if (!keepVideoPlaying || disposed || !video.paused) return;

      video.play().catch((caughtError) => {
        if (!disposed) {
          setError(caughtError.message || "Could not resume video playback.");
        }
      });
    };

    const initialize = async () => {
      if (analysis || disposed) return;
      video.pause();

      try {
        const result = await analyzeVideo(video, () => disposed);
        if (!result || disposed) return;

        analysis = result;
        const frameCanvas = document.createElement("canvas");
        frameCanvas.width = COLS;
        frameCanvas.height = analysis.rows;
        frameContext = frameCanvas.getContext("2d", {
          willReadFrequently: true,
        });

        if (!frameContext) {
          throw new Error("Could not initialize ASCII frame rendering.");
        }

        frameValues = new Uint8Array(COLS * analysis.rows);
        spareValues = new Uint8Array(COLS * analysis.rows);
        rowCharacters = Array.from(
          { length: analysis.rows },
          () => new Array(COLS),
        );
        context.font = `${FONT_SIZE}px Consolas, Menlo, monospace`;
        cellWidth = context.measureText("M").width;
        cellHeight = FONT_SIZE + 3;
        const random = seededRandom(7);
        appear = Array.from(
          { length: COLS * analysis.rows },
          () => random(),
        );

        resizeCanvas();
        await seekTo(video, 0);
        keepVideoPlaying = true;
        await video.play();
        animationId = requestAnimationFrame(render);
      } catch (caughtError) {
        if (!disposed) {
          setError(caughtError.message || "Could not process the video.");
        }
      }
    };

    const handleVideoError = () => {
      setError("Could not load her_eyes.mp4.");
    };

    const handleVideoEnded = () => {
      if (!keepVideoPlaying || disposed) return;
      video.currentTime = 0;
      resumeVideo();
    };

    video.addEventListener("loadeddata", initialize);
    video.addEventListener("error", handleVideoError);
    video.addEventListener("pause", resumeVideo);
    video.addEventListener("ended", handleVideoEnded);
    window.addEventListener("resize", resizeCanvas);

    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      initialize();
    }

    return () => {
      disposed = true;
      keepVideoPlaying = false;
      cancelAnimationFrame(animationId);
      video.pause();
      video.removeEventListener("loadeddata", initialize);
      video.removeEventListener("error", handleVideoError);
      video.removeEventListener("pause", resumeVideo);
      video.removeEventListener("ended", handleVideoEnded);
      window.removeEventListener("resize", resizeCanvas);
    };
  }, []);

  return (
    <>
      <canvas
        ref={canvasRef}
        className="character-art-canvas"
        aria-label="Animated ASCII video of eyes"
      />
      {error && (
        <div role="alert" className="character-art-error">
          {error}
        </div>
      )}
      <video
        ref={videoRef}
        src={videoSrc}
        loop
        muted
        playsInline
        preload="auto"
        aria-hidden="true"
        style={{ display: "none" }}
      />
    </>
  );
}
