/* 배포 설정: Apps Script 웹 앱 주소(…/exec)만 바꾸면 된다.
 * 주소를 비우거나 페이지 주소에 ?mock=1 을 붙이면 백엔드 없이 예시 결과로 시연한다. */
window.FITLOG_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfycbyagC6Zj5O_TPyL3Hih8TIsCsWd0ViqqtkGKlrLx5nYhX0gFaT_hE7Ip6GN7K0QYisF/exec",
  ANALYZE_TIMEOUT_MS: 45000,
  PHOTO_MAX_PX: 1024
};
