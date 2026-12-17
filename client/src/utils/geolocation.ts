export interface UserCoordinates {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  heading?: number | null;
}

function isGeolocationSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'geolocation' in navigator &&
    (typeof window === 'undefined' || window.isSecureContext)
  );
}

function toUserCoordinates(pos: GeolocationPosition): UserCoordinates {
  return {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    accuracy:
      typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
        ? pos.coords.accuracy
        : null,
    heading:
      typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading)
        ? pos.coords.heading
        : null,
  };
}

function acquireBrowserCoordinates(): Promise<UserCoordinates | null> {
  return new Promise((resolve) => {
    if (!isGeolocationSupported()) {
      resolve(null);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(toUserCoordinates(pos)),
      (err) => {
        if (err.code === 1) {
          resolve(null);
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve(toUserCoordinates(pos)),
          () => resolve(null),
          {
            enableHighAccuracy: false,
            timeout: 6000,
            maximumAge: 120000,
          }
        );
      },
      {
        enableHighAccuracy: true,
        timeout: 6000,
        maximumAge: 30000,
      }
    );
  });
}

export function requestUserLocationOnce(options?: {
  onLateUpdate?: (coords: UserCoordinates) => void;
  fastRenderBudgetMs?: number;
  signal?: AbortSignal;
}): Promise<UserCoordinates | null> {
  const budgetMs = options?.fastRenderBudgetMs ?? 1800;

  return new Promise((resolve) => {
    let settledEarly = false;

    const finishEarly = () => {
      if (!settledEarly) {
        settledEarly = true;
        resolve(null);
      }
    };

    const budgetTimer = window.setTimeout(finishEarly, budgetMs);
    if (options?.signal) {
      if (options.signal.aborted) {
        window.clearTimeout(budgetTimer);
        finishEarly();
        return;
      }
      options.signal.addEventListener(
        'abort',
        () => {
          window.clearTimeout(budgetTimer);
          finishEarly();
        },
        { once: true }
      );
    }

    void acquireBrowserCoordinates().then((coords) => {
      window.clearTimeout(budgetTimer);
      if (options?.signal?.aborted) return;
      if (!settledEarly) {
        settledEarly = true;
        resolve(coords);
      } else if (coords && options?.onLateUpdate) {
        options.onLateUpdate(coords);
      }
    });
  });
}

export function subscribeUserLocation(
  onUpdate: (coords: UserCoordinates) => void
): () => void {
  if (!isGeolocationSupported()) {
    return () => {};
  }

  let watchId: number | null = null;
  let disposed = false;
  let degradedToLowAccuracy = false;

  const clearActiveWatch = () => {
    if (watchId !== null) {
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch {
        // ignore
      }
      watchId = null;
    }
  };

  const startWatch = (highAccuracy: boolean) => {
    if (disposed) return;
    clearActiveWatch();
    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (!disposed) {
            onUpdate(toUserCoordinates(pos));
          }
        },
        (err) => {
          if (disposed) return;
          if (err.code === 1) {
            clearActiveWatch();
            return;
          }
          if (highAccuracy && !degradedToLowAccuracy) {
            degradedToLowAccuracy = true;
            startWatch(false);
          }
        },
        {
          enableHighAccuracy: highAccuracy,
          timeout: highAccuracy ? 8000 : 12000,
          maximumAge: highAccuracy ? 8000 : 45000,
        }
      );
    } catch {
      // ignore
    }
  };

  startWatch(true);

  return () => {
    disposed = true;
    clearActiveWatch();
  };
}
