import { Camera, CameraView, type PictureRef } from "expo-camera";
import { Directory, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  BackHandler,
  Button,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
} from "react-native";

type Phase =
  | "idle"
  | "permission"
  | "opening"
  | "ready"
  | "taking"
  | "delayed"
  | "captured"
  | "failed"
  | "review";

type Scene = {
  phase: Phase;
  message: string;
  picture?: PictureRef;
};

function cameraFiles(): number {
  const directory = new Directory(Paths.cache, "Camera");
  return directory.exists ? directory.list().length : 0;
}

export default function PhotoCaptureProof() {
  const camera = useRef<CameraView>(null);
  const activePicture = useRef<PictureRef | null>(null);
  const retiredPictures = useRef<PictureRef[]>([]);
  const finishDelayed = useRef<(() => void) | null>(null);
  const cameraRequest = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);
  const counts = useRef({ received: 0, released: 0 });
  const [scene, setScene] = useState<Scene>({ phase: "idle", message: "No photo staged" });
  const [previewStatus, setPreviewStatus] = useState("");
  const [metrics, setMetrics] = useState(() => ({ ...counts.current, files: cameraFiles() }));

  const readMetrics = useCallback(() => {
    if (mounted.current) setMetrics({ ...counts.current, files: cameraFiles() });
  }, []);

  const releasePicture = useCallback((picture: PictureRef) => {
    picture.release();
    counts.current.released += 1;
  }, []);

  const close = useCallback((message: string) => {
    generation.current += 1;
    if (activePicture.current) {
      retiredPictures.current.push(activePicture.current);
      activePicture.current = null;
    }
    setPreviewStatus("");
    setScene({ phase: "idle", message });
  }, []);

  useEffect(() => {
    if (scene.phase === "idle") {
      // The decoded image view has been removed before retiring its shared reference.
      for (const picture of retiredPictures.current.splice(0)) releasePicture(picture);
    }
    readMetrics();
  }, [scene.phase, readMetrics, releasePicture]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      finishDelayed.current?.();
      if (activePicture.current) releasePicture(activePicture.current);
      for (const picture of retiredPictures.current.splice(0)) releasePicture(picture);
    };
  }, [releasePicture]);

  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (scene.phase === "idle" || scene.phase === "permission") return false;
      close("Photo canceled with Android Back");
      return true;
    });
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background" && scene.phase !== "idle" && scene.phase !== "permission") {
        close("Photo canceled on background");
      }
    });
    return () => {
      back.remove();
      app.remove();
    };
  }, [scene.phase, close]);

  async function launchCamera() {
    const attempt = ++generation.current;
    // The hosted fixture uses Expo Camera's native Simulator-generated image.
    if (Platform.OS === "ios" && process.env.EXPO_PUBLIC_EDO_SIMULATED_PHOTO === "1") {
      setScene({ phase: "opening", message: "Waiting for camera" });
      return;
    }
    setScene({ phase: "permission", message: "Checking camera permission" });
    try {
      const known = await Camera.getCameraPermissionsAsync();
      const permission =
        known.granted || !known.canAskAgain ? known : await Camera.requestCameraPermissionsAsync();
      if (attempt !== generation.current) return;
      if (permission.granted) setScene({ phase: "opening", message: "Waiting for camera" });
      else close("Camera permission denied");
    } catch {
      if (attempt === generation.current) close("Could not check camera permission");
    }
  }

  async function capture(delayResult: boolean) {
    if (scene.phase !== "ready" || cameraRequest.current || !camera.current) return;
    cameraRequest.current = true;
    const attempt = generation.current;
    setScene({ phase: "taking", message: "Capturing virtual scene" });
    try {
      const picture = await camera.current.takePictureAsync({
        pictureRef: true,
        exif: false,
        base64: false,
        skipProcessing: false,
        quality: 0.45,
      });
      counts.current.received += 1;
      if (delayResult && attempt === generation.current) {
        setScene({ phase: "delayed", message: "Native photo callback held" });
        await new Promise<void>((resolve) => {
          finishDelayed.current = resolve;
        });
        finishDelayed.current = null;
      }
      if (attempt !== generation.current) {
        releasePicture(picture);
        readMetrics();
        return;
      }
      activePicture.current = picture;
      setScene({
        phase: "captured",
        message: `Native photo ${picture.width} × ${picture.height}`,
        picture,
      });
    } catch {
      if (attempt === generation.current) close("Native capture failed");
    } finally {
      cameraRequest.current = false;
    }
  }

  const attempt = generation.current;
  function markDecoded() {
    if (activePicture.current === scene.picture) setPreviewStatus("Decoded photo visible");
  }
  const showCamera = ["opening", "ready", "taking"].includes(scene.phase);
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.heading}>
        Synthetic photo lifecycle proof
      </Text>
      <Text>{scene.message}</Text>
      <Text>{`Received ${metrics.received} · Released ${metrics.released} · Camera files ${metrics.files}`}</Text>
      {showCamera && (
        <CameraView
          ref={camera}
          facing="back"
          mode="picture"
          style={styles.camera}
          onCameraReady={() => {
            if (attempt === generation.current) {
              setScene((current) =>
                current.phase === "opening" ? { phase: "ready", message: "Camera ready" } : current,
              );
            }
          }}
          onMountError={() => {
            if (attempt === generation.current) close("Could not open native camera");
          }}
        />
      )}
      {scene.picture && (
        <>
          <Image
            accessibilityLabel="Virtual camera photo"
            source={scene.picture}
            cachePolicy="none"
            contentFit="contain"
            style={styles.camera}
            onLoad={Platform.OS === "android" ? markDecoded : undefined}
            onDisplay={Platform.OS === "ios" ? markDecoded : undefined}
            onError={() => {
              if (activePicture.current === scene.picture) {
                setPreviewStatus("Could not render decoded photo");
              }
            }}
          />
          <Text>{previewStatus}</Text>
        </>
      )}
      {scene.phase === "idle" && !finishDelayed.current && (
        <Button title="Request camera" onPress={() => void launchCamera()} />
      )}
      {scene.phase === "ready" && (
        <>
          <Button title="Take photo" onPress={() => void capture(false)} />
          <Button title="Take photo with delayed delivery" onPress={() => void capture(true)} />
        </>
      )}
      {scene.phase !== "idle" && scene.phase !== "permission" && (
        <Button title="Cancel photo" onPress={() => close("Photo canceled")} />
      )}
      {scene.phase === "idle" && finishDelayed.current && (
        <Button title="Deliver delayed photo" onPress={() => finishDelayed.current?.()} />
      )}
      {scene.phase === "captured" && (
        <Button
          title="Simulate upload failure"
          onPress={() =>
            setScene({ ...scene, phase: "failed", message: "Simulated upload failed" })
          }
        />
      )}
      {scene.phase === "failed" && (
        <Button
          title="Retry simulated upload"
          onPress={() => setScene({ ...scene, phase: "review", message: "Simulated review ready" })}
        />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, paddingTop: 54, gap: 10, backgroundColor: "white", flexGrow: 1 },
  heading: { fontSize: 18, fontWeight: "bold" },
  camera: { height: 248, backgroundColor: "#303030" },
});
