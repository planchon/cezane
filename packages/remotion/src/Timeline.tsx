import { Fragment, useMemo } from "react";
import { AbsoluteFill, Easing, Img, interpolate, Sequence, spring, useCurrentFrame } from "remotion";
import { Audio, Video } from "@remotion/media";
import { lut } from "@remotion/effects/lut";
import {
  bedGainDb,
  behindPlacement,
  blendCube,
  busOf,
  type CaptionsClip,
  captionRaises,
  clipEnd,
  effectiveGrade,
  screenRanges,
  type GraphicClip,
  mainClipsIn,
  type MediaClip,
  mediaLayout,
  type Montage,
  musicMode,
  BED_DB,
  type RenderAsset,
  type SubjectPlacement,
  type TimelineProps,
} from "@cezane/core";
import { parseGraphicProps, takesFont } from "./catalog";
import { AssetsContext, LutsContext, useLuts } from "./context";
import { Captions } from "./graphics/Captions";
import { graphics } from "./graphics";
import { clamp } from "./ui/anim";

/** A LUT blended at an intensity, computed once per (LUT, intensity) for every clip that uses it. */
const blended = new Map<string, string>();
function lutAt(name: string, content: string, intensity: number): string {
  const key = `${name}@${intensity.toFixed(3)}#${content.length}`;
  let v = blended.get(key);
  if (!v) {
    v = blendCube(content, intensity);
    blended.set(key, v);
  }
  return v;
}

/** The grade of a clip as effects: its LUT applied live on the GPU (the player and an export alike). */
function useGradeEffects(clip: MediaClip, asset: RenderAsset, montage: Montage) {
  const luts = useLuts();
  const grade = effectiveGrade(clip, montage.settings, Boolean(asset.footage));
  const content = grade ? luts[grade.lut] : undefined;
  return useMemo(() => (grade && content ? [lut({ content: lutAt(grade.lut, content, grade.intensity) })] : []), [grade?.lut, grade?.intensity, content]);
}

/**
 * The cut-out piece to draw for a clip: one covering the frames it shows ([from, from + len) of the
 * clip), else (pieces made for single frames, by `look`) the one covering the current frame.
 */
function pieceFor(asset: RenderAsset, clip: MediaClip, fps: number, frame: number, from: number, len: number) {
  const eps = 1e-3;
  const t0 = clip.srcIn + (from / fps) * clip.speed;
  const t1 = clip.srcIn + ((from + len) / fps) * clip.speed;
  const whole = asset.cutouts?.find((p) => p.start <= t0 + eps && p.end >= t1 - eps);
  if (whole) return whole;
  const t = clip.srcIn + (frame / fps) * clip.speed;
  return asset.cutouts?.find((p) => p.start <= t + eps && p.end > t);
}

/**
 * A media clip. `part`: only a part of it is drawn, its own Sequence starting `part.from` frames into
 * the clip (the person's cutout over a `behind` graphic): that Sequence is premounted like any other,
 * so the cutout is loaded and on its frame before the graphic shows.
 */
const MediaClipView: React.FC<{ clip: MediaClip; asset: RenderAsset; montage: Montage; forceCutout?: boolean; part?: { from: number; len: number } }> = ({
  clip,
  asset,
  montage,
  forceCutout,
  part,
}) => {
  const offset = part?.from ?? 0;
  const frame = useCurrentFrame() + offset; // frame of the clip
  const { width: W, height: H, fps } = montage.settings;
  const effects = useGradeEffects(clip, asset, montage);
  const nw = asset.width ?? W;
  const nh = asset.height ?? H;
  const L = mediaLayout(clip, nw, nh, W, H);
  const { left, top, width: rw, height: rh } = L;

  let z = 1;
  let origin = "50% 50%";
  if (clip.zoom) {
    const zm = clip.zoom;
    const t = Math.min(1, frame / Math.max(1, clip.duration - 1));
    const e =
      zm.easing === "linear"
        ? t
        : zm.easing === "ease"
          ? Easing.inOut(Easing.cubic)(t)
          : spring({ frame, fps, config: { damping: 14, stiffness: 220, mass: 0.6 } });
    z = zm.from + (zm.to - zm.from) * e;
    origin = `${zm.x * rw}px ${zm.y * rh}px`;
  }

  let wrapper: React.CSSProperties = { opacity: clip.opacity };
  const tr = clip.transitionIn;
  if (tr && frame < tr.frames) {
    const t = interpolate(frame, [0, tr.frames], [0, 1], { ...clamp, easing: Easing.out(Easing.cubic) });
    if (tr.type === "fade") wrapper = { opacity: clip.opacity * t };
    else if (tr.type === "slide") wrapper = { opacity: clip.opacity, transform: `translateY(${(1 - t) * H}px)` };
    else if (tr.type === "zoom") wrapper = { opacity: clip.opacity * t, transform: `scale(${1.25 - 0.25 * t})` };
    else wrapper = { opacity: clip.opacity, transform: `translateX(${(1 - t) * W}px)`, filter: `blur(${(1 - t) * 24}px)` };
  }

  // The grade is applied live (LUT on the GPU); the vignette is drawn over the footage only.
  const grade = effectiveGrade(clip, montage.settings, Boolean(asset.footage));
  // A cutout not computed yet: the clip shows as is meanwhile (the server is preparing it).
  const piece = clip.cutout || forceCutout ? pieceFor(asset, clip, fps, frame, offset, part?.len ?? clip.duration) : undefined;
  const cutout = Boolean(piece);
  const k = W / 1080;
  const ow = (clip.outline?.width ?? 0) * k;
  const oc = clip.outline?.color ?? "#fff";
  const filter =
    cutout && clip.outline
      ? [`${ow}px 0`, `-${ow}px 0`, `0 ${ow}px`, `0 -${ow}px`, `${ow * 0.7}px ${ow * 0.7}px`, `-${ow * 0.7}px ${ow * 0.7}px`, `${ow * 0.7}px -${ow * 0.7}px`, `-${ow * 0.7}px -${ow * 0.7}px`]
          .map((d) => `drop-shadow(${d} 0 ${oc})`)
          .concat(`drop-shadow(0 ${14 * k}px ${24 * k}px rgba(0,0,0,0.3))`)
          .join(" ")
      : undefined;
  const style: React.CSSProperties = { position: "absolute", left, top, width: rw, height: rh, transform: `scale(${z})`, transformOrigin: origin, filter };
  // A boxed clip without cutout is a picture-in-picture: clip it to its box.
  const clipBox = clip.box && !cutout ? { left: L.box.x, top: L.box.y, width: L.box.w, height: L.box.h } : null;
  return (
    <AbsoluteFill style={{ overflow: "hidden", ...wrapper, ...(clipBox ? { clipPath: `inset(${clipBox.top}px ${W - clipBox.left - clipBox.width}px ${H - clipBox.top - clipBox.height}px ${clipBox.left}px round ${24 * k}px)` } : {}) }}>
      {asset.kind === "image" ? (
        <Img src={asset.url} style={style} effects={effects} />
      ) : piece ? (
        <PieceVideo piece={piece} clip={clip} srcAt0={clip.srcIn + (offset / fps) * clip.speed} fps={fps} style={style} effects={effects} />
      ) : (
        <Video src={asset.url} trimBefore={Math.round(clip.srcIn * fps)} playbackRate={clip.speed} muted style={style} effects={effects} />
      )}
      {grade && grade.vignette > 0 && !cutout && !clip.box && (
        <AbsoluteFill style={{ background: `radial-gradient(ellipse 75% 65% at 50% 45%, rgba(0,0,0,0) 45%, rgba(0,0,0,${(0.75 * grade.vignette).toFixed(3)}) 100%)` }} />
      )}
    </AbsoluteFill>
  );
};

/**
 * A cut-out piece, placed so its frames line up with the source (`srcAt0`: the source time at the
 * enclosing Sequence's first frame): it may start after that. Offset with the video's own `from`,
 * not a `<Sequence layout="none">`: Remotion never premounts those, so the piece would only start
 * loading on its first frame and the player would stall there.
 */
const PieceVideo: React.FC<{ piece: NonNullable<RenderAsset["cutouts"]>[number]; clip: MediaClip; srcAt0: number; fps: number; style: React.CSSProperties; effects: ReturnType<typeof useGradeEffects> }> = ({
  piece,
  clip,
  srcAt0,
  fps,
  style,
  effects,
}) => {
  const lead = ((piece.start - srcAt0) * fps) / clip.speed; // frames before the piece starts
  return (
    <Video
      src={piece.url}
      from={lead > 0.5 ? Math.round(lead) : 0}
      trimBefore={Math.max(0, Math.round((srcAt0 - piece.start) * fps))}
      playbackRate={clip.speed}
      muted
      style={style}
      effects={effects}
    />
  );
};

/** A graphic with its props; a text component without its own font takes the reel's title font. */
const GraphicClipView: React.FC<{ clip: GraphicClip; subject?: SubjectPlacement; font?: string }> = ({ clip, subject, font }) => {
  const Comp = graphics[clip.component as keyof typeof graphics];
  const props = parseGraphicProps(clip.component, font && clip.props.font == null && takesFont(clip.component) ? { ...clip.props, font } : clip.props);
  if (!Comp || !props) return null;
  return <Comp {...props} duration={clip.duration} subject={subject} />;
};

/** Where the person of the main track stands under a `behind` graphic, from the render assets. */
const placementOf = (m: Montage, assets: Record<string, RenderAsset>, g: GraphicClip) =>
  behindPlacement(m, g, (id) => {
    const a = assets[id];
    return a?.subject && a.width && a.height ? { track: a.subject, width: a.width, height: a.height } : undefined;
  });

/**
 * The person of the main track, cut out, drawn over a `behind` graphic while it shows. One Sequence
 * per main clip, exactly over the graphic: premounted (2 s in the player), so the cutout video is
 * loaded and sought before the graphic appears instead of stalling the player on its first frame.
 */
const BehindCutouts: React.FC<{ montage: Montage; assets: Record<string, RenderAsset>; g: GraphicClip }> = ({ montage, assets, g }) => (
  <>
    {mainClipsIn(montage, g.start, clipEnd(g)).map((mc) => {
      const a = assets[mc.assetId];
      if (!a?.cutouts?.length || a.kind !== "video") return null;
      const from = Math.max(g.start, mc.start);
      const to = Math.min(clipEnd(g), clipEnd(mc));
      return (
        <Sequence key={`behind-${g.id}-${mc.id}`} from={from} durationInFrames={to - from} name={`cutout ${mc.label ?? mc.id}`}>
          <MediaClipView clip={{ ...mc, transitionIn: undefined }} asset={a} montage={montage} forceCutout part={{ from: from - mc.start, len: to - from }} />
        </Sequence>
      );
    })}
  </>
);

const CaptionsClipView: React.FC<{ clip: CaptionsClip; montage: Montage }> = ({ clip, montage }) => (
  <Captions
    words={clip.words}
    style={clip.style}
    position={clip.position}
    y={clip.y}
    color={clip.color}
    font={clip.font}
    duration={clip.duration}
    raises={captionRaises(montage).map((r) => ({ ...r, start: r.start - clip.start, end: r.end - clip.start }))}
    screens={screenRanges(montage).map((r) => ({ start: r.start - clip.start, end: r.end - clip.start }))}
  />
);

/** Linear gain of a dB value. */
const lin = (db: number) => Math.pow(10, db / 20);

/**
 * The sound in the player: each clip plays its slice of the source (the voice already through the
 * montage's voice chain when it is ready), music under the voice, SFX on top. Close to the export,
 * which mixes with ffmpeg and normalizes the loudness exactly. Gains stay at or under 1.
 *
 * Each `<Audio>` is placed with its own `from`/`durationInFrames`, never inside a
 * `<Sequence layout="none">`: Remotion does not premount those, so the sound of each shot would
 * only start loading on the cut itself and the player would freeze (image and sound) until it is
 * ready, at every cut. Placed this way, it loads during the player's premount, before the cut.
 */
const PreviewAudio: React.FC<{ montage: Montage; assets: Record<string, RenderAsset> }> = ({ montage, assets }) => {
  const fps = montage.settings.fps;
  const voiceTracks = montage.tracks.filter((t) => t.kind !== "overlay" && busOf(t) === "voice");
  const voiceAsset = voiceTracks.flatMap((t) => t.clips).find((c): c is MediaClip => c.type === "media" && Boolean(assets[c.assetId]?.loudness));
  const voiceLufs = voiceAsset ? assets[voiceAsset.assetId]!.loudness! : montage.audio.targetLufs;
  const master = Math.min(1, lin(montage.audio.targetLufs - voiceLufs));
  return (
    <>
      {montage.tracks.map((t) => {
        if (t.muted) return null;
        const bus = busOf(t);
        return t.clips.map((c) => {
          if (c.type !== "media" || c.muted || c.volume === 0) return null;
          const a = assets[c.assetId];
          const src = bus === "voice" ? (a?.voiceUrl ?? a?.audioUrl) : a?.audioUrl;
          if (!a || !src) return null;
          let gain = master;
          if (bus === "music" && musicMode(montage.audio) !== "off" && a.loudness !== undefined) gain *= lin(bedGainDb(voiceLufs, a.loudness, montage.audio.bedDb ?? BED_DB));
          const v = Math.min(1, gain * c.volume);
          const fadeIn = c.fadeIn;
          const fadeOut = c.fadeOut;
          const volume = fadeIn || fadeOut ? (f: number) => v * Math.min(1, fadeIn ? f / fadeIn : 1, fadeOut ? (c.duration - f) / fadeOut : 1) : v;
          // `durationInFrames` of a media counts source frames (it plays for that / playbackRate).
          return <Audio key={`audio-${c.id}`} src={src} from={c.start} durationInFrames={c.duration * c.speed} trimBefore={Math.round(c.srcIn * fps)} playbackRate={c.speed} volume={volume} />;
        });
      })}
    </>
  );
};

/** Draws a montage at the current frame: tracks bottom → top. Silent in renders (ffmpeg mixes the sound); the player plays it (`audio`). */
export const TimelineView: React.FC<TimelineProps> = ({ montage, assets, luts, audio }) => (
  <AssetsContext.Provider value={assets}>
   <LutsContext.Provider value={luts ?? {}}>
    <AbsoluteFill style={{ background: montage.settings.background, overflow: "hidden" }}>
      {montage.tracks.map((track) =>
        track.hidden || track.kind === "audio"
          ? null
          : track.clips.map((clip) => {
              let body: React.ReactNode = null;
              if (clip.type === "media") {
                const asset = assets[clip.assetId];
                if (asset && asset.kind !== "audio") body = <MediaClipView clip={clip} asset={asset} montage={montage} />;
              } else if (clip.type === "graphic") {
                const subject = clip.behind ? placementOf(montage, assets, clip) : undefined;
                body = <GraphicClipView clip={clip} subject={subject} font={montage.settings.font} />;
                // Behind the person, whatever the framing: their cutout is drawn over the graphic. On a
                // close-up the head hides much of the text; that is for whoever placed it to judge.
                if (clip.behind)
                  return (
                    <Fragment key={clip.id}>
                      <Sequence from={clip.start} durationInFrames={clip.duration} name={clip.label ?? clip.id}>
                        {body}
                      </Sequence>
                      <BehindCutouts montage={montage} assets={assets} g={clip} />
                    </Fragment>
                  );
              } else body = <CaptionsClipView clip={clip} montage={montage} />;
              return body ? (
                <Sequence key={clip.id} from={clip.start} durationInFrames={clip.duration} name={clip.label ?? clip.id}>
                  {body}
                </Sequence>
              ) : null;
            }),
      )}
      {audio && <PreviewAudio montage={montage} assets={assets} />}
    </AbsoluteFill>
   </LutsContext.Provider>
  </AssetsContext.Provider>
);

export const Timeline: React.FC<TimelineProps> = (props) => <TimelineView {...props} />;
