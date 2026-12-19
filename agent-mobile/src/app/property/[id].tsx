import React, { useEffect, useState, useRef } from 'react';
import { StyleSheet, Text, View, TextInput, TouchableOpacity, ScrollView, ActivityIndicator, Alert, Image, SafeAreaView, Platform, Dimensions, useWindowDimensions, Linking, AppState, Keyboard } from 'react-native';
import { useLocalSearchParams, useRouter, useIsFocused } from 'expo-router';
import { activateShutter, addHardwareShutterListener, deactivateShutter, isHardwareShutterAvailable } from '../../../modules/fieldwatt-shutter/src';
import { evaluateCaptureGuard, mountHardwareShutterSession, SHUTTER_TRACE_TAG, type ShutterAdapter } from '../../utils/shutterSession';

const nativeShutterAdapter: ShutterAdapter = {
  isAvailable: isHardwareShutterAvailable,
  addListener: addHardwareShutterListener,
  activate: activateShutter,
  deactivate: deactivateShutter,
};
import { getPropertyById, queueReading, updatePropertyStatus } from '../../db/sqlite';
import { syncOfflineReadings } from '../../services/syncService';
import api from '../../utils/api';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { CameraView, Camera } from 'expo-camera';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import useAuthStore from '../../store/authStore';
import * as ScreenOrientation from 'expo-screen-orientation';

import { CameraRoll } from '@react-native-camera-roll/camera-roll';
import ViewShot from 'react-native-view-shot';
// FileSystem removed to prevent native unlinked load crash
import { sharedData } from '../../utils/sharedData';

const generateUUID = (): string => {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
};

const showAlert = (title: string, message: string) => {
  if (typeof window !== 'undefined' && window.alert) {
    window.alert(`${title}: ${message}`);
  } else {
    Alert.alert(title, message);
  }
};



export default function PropertyDetailScreen() {
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const isScreenFocused = useIsFocused();
  const { width, height } = useWindowDimensions();
  const [appState, setAppState] = useState(AppState.currentState);

  const [property, setProperty] = useState<any>(() => {
    // Sync pre-populate from shared memory store to prevent blank screens immediately
    if (sharedData.activeProperty && (
      sharedData.activeProperty.id === id || 
      sharedData.activeProperty.property_id === id ||
      String(sharedData.activeProperty.id) === String(id)
    )) {
      return sharedData.activeProperty;
    }
    return null;
  });
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Form states
  const [readingValue, setReadingValue] = useState('');
  const [statusCode, setStatusCode] = useState('reading_taken');
  const [subRemark, setSubRemark] = useState('');
  const [remarkDropdownOpen, setRemarkDropdownOpen] = useState(false);
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Custom Watermark Camera States
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraSessionId, setCameraSessionId] = useState<string | null>(null);
  const [readySessionId, setReadySessionId] = useState<string | null>(null);
  const [cameraPermissionGranted, setCameraPermissionGranted] = useState(false);
  const [currentTime, setCurrentTime] = useState('');
  const [cameraGps, setCameraGps] = useState('Fetching GPS...');
  const cameraRef = useRef<any>(null);
  const [captureTimestamp, setCaptureTimestamp] = useState('');
  const [captureGps, setCaptureGps] = useState('');
  const [watermarking, setWatermarking] = useState(false);

  // Pinch-to-zoom state for the camera
  const [zoom, setZoom] = useState(0);
  const zoomOffset = useRef(0);
  const [zoomVisible, setZoomVisible] = useState(false);
  const zoomHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const watermarkShotRef = useRef<any>(null);
  const [pendingWatermarkUri, setPendingWatermarkUri] = useState<string | null>(null);
  const [watermarkImageReady, setWatermarkImageReady] = useState(false);
  const watermarkImageReadyRef = useRef(false);

  const [photoAspect, setPhotoAspect] = useState<number | null>(null);
  const [photoWidth, setPhotoWidth] = useState<number>(width);
  const [photoHeight, setPhotoHeight] = useState<number>(height);

  useEffect(() => {
    if (!cameraActive) return;
    const updateTime = () => {
      const d = new Date();
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      const hour = String(d.getHours()).padStart(2, '0');
      const minute = String(d.getMinutes()).padStart(2, '0');
      const second = String(d.getSeconds()).padStart(2, '0');
      setCurrentTime(`${day}-${month}-${year} ${hour}:${minute}:${second}`);
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, [cameraActive]);

  useEffect(() => {
    if (!cameraActive) return;
    let isMounted = true;
    const startGpsWatch = async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status === 'granted') {
          const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          if (isMounted) {
            setCameraGps(`${loc.coords.latitude.toFixed(6)}, ${loc.coords.longitude.toFixed(6)}`);
          }
        } else {
          if (isMounted) setCameraGps('GPS Denied');
        }
      } catch (err) {
        if (isMounted) setCameraGps('GPS Unavailable');
      }
    };
    startGpsWatch();
    return () => {
      isMounted = false;
    };
  }, [cameraActive]);

  const fetchPropertyData = async () => {
    try {
      const prop = await getPropertyById(id as string);
      if (prop) {
        setProperty((prev: any) => ({ ...(prev || {}), ...prop }));
      }
      
      // Fetch reading history for property (last 3 months)
      try {
        const historyData = await api.get(`/agent/properties/${id}/history?_t=${Date.now()}`);
        setHistory(historyData);
      } catch (err) {
        console.warn('Could not load history from API (offline fallback active):', err);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPropertyData();
  }, [id]);

  useEffect(() => {
    const appStateSubscription = AppState.addEventListener('change', (nextState) => {
      setAppState(nextState);
    });
    return () => {
      appStateSubscription.remove();
      openAttemptIdRef.current++;
      if (cameraSessionIdRef.current) {
        deactivateShutter(cameraSessionIdRef.current);
      }
      // Ensure orientation is reset when leaving this screen
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    };
  }, []);



  // Effect to process and burn watermark into static image after capture / gallery pick
  useEffect(() => {
    if (!pendingWatermarkUri) return;

    let isSubscribed = true;

    const burnWatermark = async () => {
      try {
        setWatermarking(true);
        watermarkImageReadyRef.current = false;
        setWatermarkImageReady(false);

        // 1. Fast pre-compress/resize to 1080px to make ViewShot render instantly without UI lag
        let targetUri = pendingWatermarkUri;
        try {
          const manipulated = await ImageManipulator.manipulateAsync(
            pendingWatermarkUri,
            [{ resize: { width: 1080 } }],
            { compress: 0.92, format: ImageManipulator.SaveFormat.JPEG }
          );
          targetUri = manipulated.uri;
        } catch (e) {
          console.warn('Fast resize skipped, using raw image:', e);
        }

        // Get dimensions of optimized image
        const { width: imgW, height: imgH } = await new Promise<{ width: number; height: number }>((resolve) => {
          Image.getSize(
            targetUri,
            (w, h) => resolve({ width: w, height: h }),
            () => resolve({ width: 1080, height: 1440 })
          );
        });

        if (!isSubscribed) return;
        setPhotoAspect(imgW / imgH);
        setPhotoWidth(imgW > width ? width : imgW);
        setPhotoHeight(imgW > width ? Math.round(width * (imgH / imgW)) : imgH);

        // Wait for the Image inside ViewShot to fully decode its bitmap before capturing.
        await new Promise<void>((resolve) => {
          const deadline = Date.now() + 3000; // 3s safety timeout
          const check = () => {
            if (watermarkImageReadyRef.current || Date.now() >= deadline) {
              resolve();
            } else {
              setTimeout(check, 30);
            }
          };
          setTimeout(check, 30); // first check after one frame
        });

        // Give the Android Yoga layout engine 150ms to settle the new dimensions
        await new Promise((resolve) => setTimeout(resolve, 150));

        if (watermarkShotRef.current) {
          const watermarkedUri = await watermarkShotRef.current.capture({
            format: 'jpg',
            quality: 0.95,
            result: 'tmpfile',
          });

          if (!isSubscribed) return;

          // Save final watermarked image to user's gallery
          CameraRoll.saveAsset(watermarkedUri, { type: 'photo' }).catch(err => {
            console.warn('Background gallery save notice:', err);
          });

          console.log('✔ [PREVIEW DIAGNOSTIC] Assigning photoUri (watermarked):', watermarkedUri);
          try {
            const { width: w, height: h } = await new Promise<{ width: number; height: number }>((resolve) => {
              Image.getSize(
                watermarkedUri,
                (w, h) => resolve({ width: w, height: h }),
                () => resolve({ width: 0, height: 0 })
              );
            });
            console.log('✔ [PREVIEW DIAGNOSTIC] watermarkedUri dimensions:', `${w}x${h}`);
          } catch (e) {
            console.warn('Failed to load dimensions:', e);
          }
          console.log(SHUTTER_TRACE_TAG, 'processing_completed mode=watermarked');
          setPhotoUri(watermarkedUri);
        } else {
          console.log(SHUTTER_TRACE_TAG, 'processing_completed mode=target_raw');
          console.log('✔ [PREVIEW DIAGNOSTIC] Assigning photoUri (target):', targetUri);
          setPhotoUri(targetUri);
        }
      } catch (err) {
        console.log(SHUTTER_TRACE_TAG, 'processing_completed mode=fallback_raw');
        console.warn('Watermark burn error, using base photo:', err);
        console.log('✔ [PREVIEW DIAGNOSTIC] Assigning photoUri (fallback raw):', pendingWatermarkUri);
        setPhotoUri(pendingWatermarkUri);
      } finally {
        if (isSubscribed) {
          setPendingWatermarkUri(null);
          setWatermarking(false);
        }
      }
    };

    burnWatermark();

    return () => {
      isSubscribed = false;
    };
  }, [pendingWatermarkUri]);

  const isCapturingRef = useRef(false);
  const isOpeningCameraRef = useRef(false);
  const openAttemptIdRef = useRef(0);
  const sessionCounterRef = useRef(0);
  const captureFnRef = useRef<(source: 'screen' | 'hardware', eventSessionId?: string | null) => Promise<void> | void>(() => {});
  const cameraActiveRef = useRef(cameraActive);
  const cameraSessionIdRef = useRef<string | null>(cameraSessionId);
  const readySessionIdRef = useRef<string | null>(readySessionId);
  const cameraPermissionRef = useRef(cameraPermissionGranted);
  const screenFocusedRef = useRef(isScreenFocused);
  const appStateRef = useRef(appState);
  const photoUriRef = useRef(photoUri);
  const pendingWatermarkUriRef = useRef(pendingWatermarkUri);
  const watermarkingRef = useRef(watermarking);
  const submittingRef = useRef(submitting);
  const currentTimeRef = useRef(currentTime);
  const cameraGpsRef = useRef(cameraGps);

  cameraActiveRef.current = cameraActive;
  cameraSessionIdRef.current = cameraSessionId;
  readySessionIdRef.current = readySessionId;
  cameraPermissionRef.current = cameraPermissionGranted;
  screenFocusedRef.current = isScreenFocused;
  appStateRef.current = appState;
  photoUriRef.current = photoUri;
  pendingWatermarkUriRef.current = pendingWatermarkUri;
  watermarkingRef.current = watermarking;
  submittingRef.current = submitting;
  currentTimeRef.current = currentTime;
  cameraGpsRef.current = cameraGps;

  useEffect(() => {
    if (!isScreenFocused || appState !== 'active') {
      // Cancel any pending camera-opening sequence if screen loses focus or app leaves foreground.
      openAttemptIdRef.current++;
    }
  }, [isScreenFocused, appState]);

  const canCaptureWithShutter =
    cameraActive &&
    cameraSessionId !== null &&
    readySessionId === cameraSessionId &&
    cameraPermissionGranted &&
    isScreenFocused &&
    appState === 'active' &&
    !photoUri &&
    !pendingWatermarkUri &&
    !watermarking &&
    !submitting;

  const closeCamera = async () => {
    openAttemptIdRef.current++;
    const closingSession = cameraSessionIdRef.current;
    if (closingSession) {
      deactivateShutter(closingSession);
    }
    cameraActiveRef.current = false;
    cameraSessionIdRef.current = null;
    readySessionIdRef.current = null;
    setCameraSessionId(null);
    setReadySessionId(null);
    setCameraActive(false);
    console.log(SHUTTER_TRACE_TAG, `camera_closed session=${closingSession}`);
    try {
      await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
    } catch (e) {
      console.warn('Failed to lock orientation on camera close:', e);
    }
  };

  const handleCapture = async (triggerSource: 'screen' | 'hardware' = 'screen', eventSessionId?: string | null) => {
    const guard = evaluateCaptureGuard({
      isCapturing: isCapturingRef.current,
      hasCameraRef: Boolean(cameraRef.current),
      cameraActive: cameraActiveRef.current,
      activeSessionId: cameraSessionIdRef.current,
      readySessionId: readySessionIdRef.current,
      permissionGranted: cameraPermissionRef.current,
      screenFocused: screenFocusedRef.current,
      appState: appStateRef.current,
      hasPhotoUri: Boolean(photoUriRef.current),
      hasPendingWatermark: Boolean(pendingWatermarkUriRef.current),
      watermarking: watermarkingRef.current,
      submitting: submittingRef.current,
      eventSessionId: triggerSource === 'hardware' ? eventSessionId ?? null : undefined,
    });

    if (!guard.allowed) {
      console.log(
        SHUTTER_TRACE_TAG,
        `capture_rejected source=${triggerSource} reason=${guard.reason} session=${cameraSessionIdRef.current} readySession=${readySessionIdRef.current}`
      );
      return;
    }

    const activeSession = cameraSessionIdRef.current;
    isCapturingRef.current = true;
    console.log(SHUTTER_TRACE_TAG, `capture_started source=${triggerSource} session=${activeSession}`);

    try {
      // Snapshot the timestamp and GPS at the exact moment of capture
      setCaptureTimestamp(currentTimeRef.current);
      setCaptureGps(cameraGpsRef.current);

      // Take the raw photo
      const photo = await cameraRef.current.takePictureAsync({ quality: 1.0, skipProcessing: false, exif: false });
      console.log(SHUTTER_TRACE_TAG, `capture_completed source=${triggerSource} session=${activeSession}`);

      // Deactivate owned shutter session and close camera immediately
      if (activeSession) {
        deactivateShutter(activeSession);
      }
      cameraActiveRef.current = false;
      cameraSessionIdRef.current = null;
      readySessionIdRef.current = null;
      setCameraSessionId(null);
      setReadySessionId(null);
      setCameraActive(false);
      try {
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      } catch (e) {}

      setPendingWatermarkUri(photo.uri);
    } catch (err) {
      console.log(SHUTTER_TRACE_TAG, `capture_failed source=${triggerSource} session=${activeSession}`);
      console.error('Capture failed:', err);
      showAlert('Capture Error', 'Failed to take photo. Please try again.');
    } finally {
      isCapturingRef.current = false;
    }
  };

  captureFnRef.current = handleCapture;

  useEffect(() => {
    if (!canCaptureWithShutter || !cameraSessionId) {
      console.log(
        SHUTTER_TRACE_TAG,
        `js_shutter_disarmed active=${cameraActive} session=${cameraSessionId} readySession=${readySessionId} focused=${isScreenFocused} appState=${appState} nativeAvail=${isHardwareShutterAvailable()}`
      );
      return;
    }

    const mountedSessionId = cameraSessionId;
    const { cleanup } = mountHardwareShutterSession({
      sessionId: mountedSessionId,
      adapter: nativeShutterAdapter,
      isSessionCurrent: (sid) => cameraActiveRef.current && cameraSessionIdRef.current === sid,
      onShutter: (event) => {
        captureFnRef.current('hardware', event.sessionId);
      },
    });

    return cleanup;
  }, [canCaptureWithShutter, cameraSessionId]);

  const handleCapturePhoto = async () => {
    if (isOpeningCameraRef.current || cameraActiveRef.current) {
      console.log(SHUTTER_TRACE_TAG, 'camera_open_ignored_already_opening_or_active');
      return;
    }

    Keyboard.dismiss();
    isOpeningCameraRef.current = true;
    const attemptId = ++openAttemptIdRef.current;

    const isOpenCancelled = () =>
      openAttemptIdRef.current !== attemptId ||
      !screenFocusedRef.current ||
      appStateRef.current !== 'active';

    try {
      const { status } = await Camera.requestCameraPermissionsAsync();
      if (isOpenCancelled()) {
        console.log(SHUTTER_TRACE_TAG, 'camera_open_aborted_after_permission');
        return;
      }
      if (status !== 'granted') {
        setCameraPermissionGranted(false);
        showAlert('Camera Permission Required', 'We need access to the camera to document the reading.');
        return;
      }
      setCameraPermissionGranted(true);

      // Lock orientation based on status code
      try {
        if (statusCode === 'reading_taken') {
          console.log('Locking orientation to LANDSCAPE for meter reading photo.');
          await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
        } else {
          console.log('Locking orientation to PORTRAIT_UP for door locked/other photo.');
          await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
        }
        if (isOpenCancelled()) {
          ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
          console.log(SHUTTER_TRACE_TAG, 'camera_open_aborted_after_orientation');
          return;
        }
        // Wait for Android to finish the rotation transition before mounting CameraView
        await new Promise(resolve => setTimeout(resolve, 350));
      } catch (orientationErr) {
        console.warn('Orientation lock failed on this device, opening camera anyway:', orientationErr);
      }

      if (isOpenCancelled()) {
        ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
        console.log(SHUTTER_TRACE_TAG, 'camera_open_aborted_before_mount');
        return;
      }

      const nextSessionId = `cam_${++sessionCounterRef.current}_${Date.now()}`;
      cameraActiveRef.current = true;
      cameraSessionIdRef.current = nextSessionId;
      readySessionIdRef.current = null;
      setCameraSessionId(nextSessionId);
      setReadySessionId(null);
      setZoom(0);
      zoomOffset.current = 0;
      setCameraActive(true);
      console.log(SHUTTER_TRACE_TAG, `camera_opened session=${nextSessionId}`);
    } catch (err) {
      console.error('Failed to request camera permission:', err);
      showAlert('Camera Error', 'Could not open the camera. Please try again.');
    } finally {
      isOpeningCameraRef.current = false;
    }
  };

  const handlePickFromGallery = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        showAlert('Gallery Permission Required', 'We need access to your photo library to upload an image.');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 1.0,
        allowsEditing: false,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) return;

      const selectedUri = result.assets[0].uri;

      // Timestamp snapshot immediately
      const d = new Date();
      const ts = `${String(d.getDate()).padStart(2,'0')}-${String(d.getMonth()+1).padStart(2,'0')}-${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
      setCaptureTimestamp(ts);

      // Fast non-blocking GPS snapshot
      (async () => {
        try {
          const lastLoc = await Location.getLastKnownPositionAsync();
          if (lastLoc) {
            setCaptureGps(`${lastLoc.coords.latitude.toFixed(6)}, ${lastLoc.coords.longitude.toFixed(6)}`);
          } else {
            const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low });
            setCaptureGps(`${loc.coords.latitude.toFixed(6)}, ${loc.coords.longitude.toFixed(6)}`);
          }
        } catch (e) {
          setCaptureGps('GPS Unavailable');
        }
      })();

      // Feed into watermark pipeline immediately
      setPendingWatermarkUri(selectedUri);
    } catch (err) {
      console.error('Gallery pick failed:', err);
      showAlert('Gallery Error', 'Could not open gallery. Please try again.');
    }
  };

  const uploadPhotoToSupabase = async (uri: string): Promise<string> => {
    if (uri.startsWith('http')) return uri;
    
    const filename = `meter_${Date.now()}.jpg`;
    
    const { uploadUrl, photoUrl } = await api.post('/agent/upload-url', {
      filename,
      contentType: 'image/jpeg'
    });

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl);
      xhr.setRequestHeader('Content-Type', 'image/jpeg');
      xhr.onreadystatechange = () => {
        if (xhr.readyState === 4) {
          if (xhr.status === 200 || xhr.status === 201) {
            resolve(photoUrl);
          } else {
            reject(new Error(`Upload failed: ${xhr.status}`));
          }
        }
      };
      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.send({ uri, type: 'image/jpeg', name: filename } as any);
    });
  };

  const goBackSafe = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  const handleSubmit = async () => {
    // Validations
    if (!property?.assignment_id) {
      showAlert('Assignment Error', 'Assignment not found for this property. Please return to work list and tap Sync to refresh.');
      return;
    }
    if (statusCode === 'reading_taken' && !readingValue) {
      showAlert('Validation Error', 'Reading value is required.');
      return;
    }
    if (!subRemark) {
      showAlert('Validation Error', 'Please select a remark.');
      return;
    }

    const requiresPhoto = ['reading_taken', 'door_locked'].includes(statusCode);
    if (requiresPhoto && !photoUri) {
      showAlert('Validation Error', 'Photo verification is mandatory for this status.');
      return;
    }

    setSubmitting(true);
    try {
      // 1. Fetch GPS coordinates
      let gpsLat: number | null = null;
      let gpsLng: number | null = null;
      let gpsAccuracy: number | null = null;

      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status === 'granted') {
          const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          gpsLat = loc.coords.latitude;
          gpsLng = loc.coords.longitude;
          gpsAccuracy = loc.coords.accuracy;
        }
      } catch (err) {
        console.warn('Location fetching failed:', err);
      }

      // 2. Queue reading locally with raw local photoUri (upload happens during background sync)
      const uuid = generateUUID();
      
      await queueReading({
        assignment_id: property.assignment_id,
        idempotency_key: uuid,
        reading_value: readingValue || null,
        status_code: statusCode,
        photo_url: photoUri || null,
        note: subRemark + (note ? ` | ${note}` : ''),
        gps_lat: gpsLat,
        gps_lng: gpsLng,
        gps_accuracy: gpsAccuracy,
        submitted_at: new Date().toISOString()
      });

      // Immediately mark property as done in local SQLite so UI updates without waiting for sync
      await updatePropertyStatus(property.assignment_id, statusCode);

      // Fire auto-sync immediately in background (fails silently if offline, queue persists)
      syncOfflineReadings().catch((err) => {
        console.warn('Immediate auto-sync failure:', err.message);
      });

      showAlert('Reading Saved', 'Meter reading successfully logged to sync queue.');
      goBackSafe();
    } catch (err: any) {
      showAlert('Submission Error', err.message || 'Failed to save reading.');
    } finally {
      setSubmitting(false);
    }
  };

  if (cameraActive) {
    const isLandscape = width > height;
    const watermarkPadding = isLandscape ? 20 : 12;
    const watermarkFontSize = isLandscape ? 13 : 11;

    const agentName = useAuthStore.getState().user?.name || 'Default Agent';
    const bpNoStr = (property?.bp_no || 'N/A').toString();
    const meterNo = property?.meter_no || 'N/A';

    // ponytail: pinch gesture built from already-installed RNGH — no new deps
    const pinchGesture = Gesture.Pinch()
      .onStart(() => {
        zoomOffset.current = zoom;
      })
      .onUpdate((e) => {
        // scale 1 = no change; clamp result to [0, 1]
        const next = Math.min(1, Math.max(0, zoomOffset.current + (e.scale - 1) * 0.3));
        setZoom(next);
        setZoomVisible(true);
        if (zoomHideTimer.current) clearTimeout(zoomHideTimer.current);
        zoomHideTimer.current = setTimeout(() => setZoomVisible(false), 1500);
      })
      .runOnJS(true);

    return (
      <View style={styles.cameraContainer}>
        <GestureDetector gesture={pinchGesture}>
          <View style={{ flex: 1, width: '100%', height: '100%' }}>
            <CameraView
              key={cameraSessionId || 'camera'}
              style={{ flex: 1 }}
              ref={cameraRef}
              facing="back"
              zoom={zoom}
              onCameraReady={() => {
                const mountedSession = cameraSessionId;
                if (mountedSession && cameraSessionIdRef.current === mountedSession) {
                  readySessionIdRef.current = mountedSession;
                  setReadySessionId(mountedSession);
                  console.log(SHUTTER_TRACE_TAG, `camera_ready session=${mountedSession}`);
                } else {
                  console.log(SHUTTER_TRACE_TAG, `camera_ready_ignored_stale mounted=${mountedSession} current=${cameraSessionIdRef.current}`);
                }
              }}
            />

            {/* Watermark overlay — visible while shooting, visual only */}
            <View style={[styles.watermarkOverlay, { padding: watermarkPadding }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <Text style={[styles.watermarkText, { fontSize: watermarkFontSize }]}>{agentName}</Text>
                <Text style={[styles.watermarkText, { fontSize: watermarkFontSize }]}>{currentTime}</Text>
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                <Text style={[styles.watermarkText, { fontSize: watermarkFontSize }]}>Meter: {meterNo}</Text>
                <Text style={[styles.watermarkText, { fontSize: watermarkFontSize }]}>BP: {bpNoStr}</Text>
              </View>
            </View>

            {/* Zoom level badge — appears briefly on pinch, auto-hides */}
            {zoomVisible && (
              <View style={{
                position: 'absolute', top: 16, alignSelf: 'center',
                backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 20,
                paddingHorizontal: 14, paddingVertical: 5,
              }}>
                <Text style={{ color: '#fff', fontSize: 13, fontWeight: '600' }}>
                  {zoom < 0.01 ? '1×' : `${(1 + zoom * 9).toFixed(1)}×`}
                </Text>
              </View>
            )}
          </View>
        </GestureDetector>

        {/* Shutter controls */}
        <View style={styles.cameraControls}>
          <TouchableOpacity
            style={styles.cancelCameraButton}
            onPress={closeCamera}
          >
            <Text style={styles.cancelCameraText}>Cancel</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.shutterButton}
            onPress={() => handleCapture('screen')}
          >
            <View style={styles.shutterButtonInner} />
          </TouchableOpacity>
          
          <View style={{ width: 60 }} />
        </View>
      </View>
    );
  }

  // Still loading and no data from nav params yet — show spinner
  if (loading && !property) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator color="#111827" size="large" />
      </View>
    );
  }

  // Finished loading but property is genuinely not found — show error instead of blank
  if (!property) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center', gap: 12 }]}>
        <Text style={{ fontSize: 32 }}>⚠️</Text>
        <Text style={{ color: '#111827', fontSize: 16, fontWeight: '600' }}>Property not found</Text>
        <Text style={{ color: '#6b7280', fontSize: 13, textAlign: 'center', paddingHorizontal: 32 }}>
          Could not load property data. Go back and tap the flat again.
        </Text>
        <TouchableOpacity onPress={goBackSafe} style={{ marginTop: 8, paddingHorizontal: 24, paddingVertical: 10, backgroundColor: '#111827', borderRadius: 8 }}>
          <Text style={{ color: '#fff', fontWeight: '600' }}>Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const PRIMARY_STATUSES = [
    { code: 'reading_taken', label: 'Reading Taken ✅' },
    { code: 'door_locked', label: 'Door Lock 🔒' },
  ];

  const SUB_REMARKS: Record<string, string[]> = {
    reading_taken: [
      'Actual Meter Reading',
      'Meter No. Mismatch',
      'Not Using Gas',
      'Address Correction',
      'Meter Disconnection',
      'Temporary Disconnection',
      'Meter Change',
      'Meter Faulty',
    ],
    door_locked: [
      'Door Locked',
      'Address Not Found',
      'Customer Not Allowing',
      'Society Not Allowing',
      'Conversion Not Done',
      'Meter Not Installed',
      'No Gas Connection',
    ],
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={goBackSafe} style={styles.backButton}>
          <Text style={{ color: '#111827', fontSize: 22 }}>←</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>BP: {property.bp_no || property.serial_no}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContainer}>
        {/* Property details */}
        <View style={styles.section}>
          <Text style={styles.consumerName}>{property.consumer_name}</Text>
          <Text style={styles.address}>{property.address}</Text>
          <Text style={styles.detailText}>Meter number: <Text style={{ color: '#111827', fontWeight: '600' }}>{property.meter_no || 'N/A'}</Text></Text>
          <Text style={styles.detailText}>Type: <Text style={{ color: '#111827', fontWeight: '600', textTransform: 'capitalize' }}>{(property.property_type || '').replace('_', ' ')}</Text></Text>
          {property.phone_number ? (
            <TouchableOpacity 
              onPress={() => Linking.openURL(`tel:${property.phone_number}`)}
              style={{ flexDirection: 'row', alignItems: 'center', marginTop: 10, backgroundColor: '#eff6ff', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, alignSelf: 'flex-start' }}
            >
              <Text style={{ fontSize: 14, marginRight: 6 }}>📞</Text>
              <Text style={{ color: '#1d4ed8', fontWeight: '600', fontSize: 14 }}>
                Call: {property.phone_number}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Previous Reading History */}
        {history.length > 0 ? (
          <View style={[styles.section, { borderTopWidth: 1, borderTopColor: '#e5e7eb', paddingTop: 20 }]}>
            <Text style={styles.sectionTitle}>Reading History</Text>
            {history.map((h, i) => (
              <View key={i} style={styles.historyRow}>
                <Text style={styles.historyCycle}>{h.cycle_label || 'Past Month'}</Text>
                <Text style={styles.historyValue}>
                  {h.reading_value ? `${h.reading_value} kWh` : (h.status_code || '').replace('_', ' ')}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Form elements */}
        <View style={[styles.section, { borderTopWidth: 1, borderTopColor: '#e5e7eb', paddingTop: 20 }]}>
          <Text style={styles.sectionTitle}>Submit Reading</Text>

          {/* Primary Status Selector */}
          <Text style={styles.label}>Visit Status</Text>
          <View style={{ flexDirection: 'row', gap: 12, marginBottom: 16 }}>
            {PRIMARY_STATUSES.map(s => (
              <TouchableOpacity
                key={s.code}
                style={[
                  styles.statusButton,
                  { flex: 1 },
                  statusCode === s.code && styles.statusButtonActive
                ]}
                onPress={() => {
                  setStatusCode(s.code);
                  setSubRemark('');
                  setRemarkDropdownOpen(false);
                }}
              >
                <Text style={[styles.statusButtonText, statusCode === s.code && styles.statusButtonTextActive]}>
                  {s.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Sub Remark Dropdown */}
          <Text style={styles.label}>
            {statusCode === 'reading_taken' ? 'Reading Remark' : 'Door Lock Reason'}
          </Text>
          <View style={{
            borderWidth: 1,
            borderColor: '#d1d5db',
            borderRadius: 10,
            marginBottom: 16,
            backgroundColor: '#fff',
            overflow: 'hidden',
          }}>
            <TouchableOpacity
              style={{
                paddingVertical: 14,
                paddingHorizontal: 16,
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
              onPress={() => setRemarkDropdownOpen(prev => !prev)}
            >
              <Text style={{ fontSize: 14, color: subRemark ? '#111827' : '#9ca3af', fontWeight: subRemark ? '600' : '400' }}>
                {subRemark || 'Select a remark...'}
              </Text>
              <Text style={{ fontSize: 12, color: '#6b7280' }}>{remarkDropdownOpen ? '▲' : '▼'}</Text>
            </TouchableOpacity>

            {remarkDropdownOpen && (
              <View style={{ borderTopWidth: 1, borderTopColor: '#e5e7eb' }}>
                {SUB_REMARKS[statusCode]?.map(remark => (
                  <TouchableOpacity
                    key={remark}
                    style={{
                      paddingVertical: 12,
                      paddingHorizontal: 16,
                      backgroundColor: subRemark === remark ? '#111827' : '#fff',
                      borderBottomWidth: 1,
                      borderBottomColor: '#f3f4f6',
                    }}
                    onPress={() => {
                      setSubRemark(remark);
                      setRemarkDropdownOpen(false);
                    }}
                  >
                    <Text style={{
                      fontSize: 14,
                      color: subRemark === remark ? '#fff' : '#374151',
                      fontWeight: subRemark === remark ? '600' : '400',
                    }}>
                      {remark}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>

          {/* Reading Value input */}
          {statusCode === 'reading_taken' ? (
            <View style={styles.formGroup}>
              <Text style={styles.label}>Reading Value</Text>
              <TextInput
                style={styles.input}
                placeholder="Enter reading..."
                placeholderTextColor="#8b9bb4"
                value={readingValue}
                onChangeText={setReadingValue}
              />
            </View>
          ) : null}

          {/* Photo attachment zone */}
          {['reading_taken', 'door_locked'].includes(statusCode) ? (
            <View style={styles.formGroup}>
              <Text style={styles.label}>Verification Photo (Mandatory)</Text>
              {photoUri ? (
                <View style={styles.photoContainer}>
                  <Image
                    source={{ uri: photoUri! }}
                    style={{ width: '100%', height: 200, borderRadius: 12, marginBottom: 8, backgroundColor: '#ffffff' }}
                    resizeMode="contain"
                    fadeDuration={0}
                    onLoad={() => console.log('✔ [PREVIEW DIAGNOSTIC] Preview Image loaded successfully')}
                    onError={(e) => console.warn('❌ [PREVIEW DIAGNOSTIC] Preview Image load error:', e.nativeEvent.error)}
                  />
                  <TouchableOpacity onPress={() => setPhotoUri(null)} style={styles.removePhotoBtn}>
                    <Text style={styles.removePhotoText}>Remove & Retake</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.photoUploadBox}>
                  <Text style={{ fontSize: 24, marginBottom: 8 }}>📷</Text>
                  <Text style={[styles.photoUploadText, { marginBottom: 16 }]}>Add Verification Photo</Text>
                  <View style={{ flexDirection: 'row', gap: 12, width: '100%' }}>
                    <TouchableOpacity
                      onPress={handleCapturePhoto}
                      style={[styles.photoActionBtn, { flex: 1, backgroundColor: '#111827' }]}
                    >
                      <Text style={{ fontSize: 18 }}>📸</Text>
                      <Text style={[styles.photoActionBtnText, { color: '#fff' }]}>Camera</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={handlePickFromGallery}
                      style={[styles.photoActionBtn, { flex: 1, backgroundColor: '#f3f4f6', borderWidth: 1, borderColor: '#d1d5db' }]}
                    >
                      <Text style={{ fontSize: 18 }}>🖼️</Text>
                      <Text style={[styles.photoActionBtnText, { color: '#374151' }]}>Gallery</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
            </View>
          ) : null}

          {/* Note inputs */}
          <View style={styles.formGroup}>
            <Text style={styles.label}>Optional Note</Text>
            <TextInput
              style={[styles.input, { height: 80, textAlignVertical: 'top' }]}
              placeholder="Add details, comments, access difficulties..."
              placeholderTextColor="#8b9bb4"
              multiline
              numberOfLines={3}
              value={note}
              onChangeText={setNote}
            />
          </View>

          {watermarking && (
            <Text style={{ color: '#f5a623', textAlign: 'center', marginBottom: 8, fontSize: 13 }}>
              ⏳ Processing photo watermark...
            </Text>
          )}

          <TouchableOpacity 
            onPress={handleSubmit} 
            disabled={submitting || watermarking}
            style={[styles.submitBtn, (submitting || watermarking) && { opacity: 0.6 }]}
          >
            {submitting ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <Text style={styles.submitBtnText}>Submit Operations Entry</Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>


      {pendingWatermarkUri && (
        <View style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: photoWidth,
          height: photoHeight,
          zIndex: -1000, // rendering underneath everything, completely invisible to the user
          opacity: 0.99, // fully opaque to force Android to render and layout the hierarchy
          backgroundColor: '#000',
          overflow: 'hidden',
        }}>
          <ViewShot
            ref={watermarkShotRef}
            options={{ format: 'jpg', quality: 0.95 }}
            style={{
              width: photoWidth,
              height: photoHeight,
              backgroundColor: '#000',
            }}
          >
            <View collapsable={false} style={{ width: photoWidth, height: photoHeight, backgroundColor: '#000' }}>
              <Image
                source={{ uri: pendingWatermarkUri }}
                style={{ width: photoWidth, height: photoHeight }}
                resizeMode="stretch"
                onLoad={() => {
                  watermarkImageReadyRef.current = true;
                  setWatermarkImageReady(true);
                }}
              />
              {/* Watermark overlay container covering the ViewShot */}
              <View collapsable={false} style={{
                position: 'absolute',
                top: 0, left: 0, right: 0, bottom: 0,
                justifyContent: 'space-between',
                backgroundColor: 'transparent',
              }}>
                {/* Top Row */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', padding: 8 }}>
                  <Text style={styles.burnedWatermarkText} numberOfLines={1}>
                    {useAuthStore.getState().user?.name || 'Agent'}
                  </Text>
                  <Text style={styles.burnedWatermarkText} numberOfLines={1}>
                    {captureTimestamp}
                  </Text>
                </View>
                {/* Bottom Row */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', padding: 8 }}>
                  <Text style={styles.burnedWatermarkText} numberOfLines={1}>
                    Meter: {property?.meter_no || 'N/A'}
                  </Text>
                  <Text style={styles.burnedWatermarkText} numberOfLines={1}>
                    BP: {(property?.bp_no || property?.raw_sap_data?.['BP No.'] || 'N/A').toString()}
                  </Text>
                </View>
              </View>
            </View>
          </ViewShot>
        </View>
      )}

    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f9fafb',
  },
  loadingContainer: {
    flex: 1,
    backgroundColor: '#f9fafb',
    justifyContent: 'center',
    alignItems: 'center',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e5e7eb',
    backgroundColor: '#ffffff',
  },
  backButton: {
    padding: 8,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#111827',
  },
  scrollContainer: {
    paddingVertical: 20,
  },
  section: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111827',
    marginBottom: 12,
  },
  consumerName: {
    fontSize: 18,
    fontWeight: '700',
    color: '#111827',
  },
  address: {
    fontSize: 13,
    color: '#6b7280',
    marginTop: 4,
    marginBottom: 8,
  },
  detailText: {
    fontSize: 13,
    color: '#374151',
    marginTop: 2,
  },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e5e7eb',
  },
  historyCycle: {
    fontSize: 13,
    color: '#6b7280',
  },
  historyValue: {
    fontSize: 13,
    fontWeight: '600',
    color: '#111827',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#374151',
    marginBottom: 6,
  },
  statusGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 16,
  },
  statusButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#f3f4f6',
    borderWidth: 1,
    borderColor: '#e5e7eb',
  },
  statusButtonActive: {
    backgroundColor: '#111827',
    borderColor: '#111827',
  },
  statusButtonText: {
    fontSize: 12,
    color: '#374151',
    fontWeight: '500',
  },
  statusButtonTextActive: {
    color: '#ffffff',
    fontWeight: '600',
  },
  formGroup: {
    marginBottom: 16,
  },
  input: {
    borderWidth: 1,
    borderColor: '#d1d5db',
    borderRadius: 8,
    backgroundColor: '#ffffff',
    color: '#111827',
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontSize: 14,
  },
  photoUploadBox: {
    borderWidth: 2,
    borderColor: '#e5e7eb',
    borderStyle: 'dashed',
    borderRadius: 12,
    backgroundColor: '#ffffff',
    padding: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoUploadText: {
    color: '#6b7280',
    fontSize: 13,
    fontWeight: '500',
  },
  photoActionBtn: {
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  photoActionBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  photoContainer: {
    alignItems: 'center',
  },
  removePhotoBtn: {
    paddingVertical: 6,
    paddingHorizontal: 16,
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
    borderWidth: 1,
    borderRadius: 8,
  },
  removePhotoText: {
    color: '#991b1b',
    fontSize: 12,
    fontWeight: '600',
  },
  submitBtn: {
    backgroundColor: '#111827',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 16,
  },
  submitBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 14,
  },
  cameraContainer: {
    flex: 1,
    backgroundColor: '#000000',
  },
  watermarkOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'space-between',
    padding: 16,
    paddingTop: Platform.OS === 'ios' ? 50 : 20,
    paddingBottom: 40,
    pointerEvents: 'none',
  },
  watermarkText: {
    color: '#ffff00',
    fontSize: 11,
    fontWeight: 'bold',
    backgroundColor: 'rgba(0,0,0,0.45)',
    padding: 4,
    borderRadius: 4,
    overflow: 'hidden',
  },
  burnedWatermarkText: {
    color: '#FFEB3B',
    fontSize: 14,
    fontWeight: 'bold',
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexShrink: 1,
  },
  cameraControls: {
    position: 'absolute',
    bottom: 40,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  cancelCameraButton: {
    padding: 12,
  },
  cancelCameraText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '600',
  },
  shutterButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    borderColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterButtonInner: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#ffffff',
  },
});
