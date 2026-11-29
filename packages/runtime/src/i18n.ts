/**
 * Localized default strings for system components (labels the registry says are "localized by the host").
 * Keyed by the viewer's locale (ko, else en); shared by both renderers so they cannot drift.
 */
export type UiLang = 'ko' | 'en';

export function uiLang(locale: string | undefined): UiLang {
  return locale && /^ko(?:-|$)/i.test(locale) ? 'ko' : 'en';
}

const STRINGS = {
  follow: { ko: '팔로우', en: 'Follow' },
  following: { ko: '팔로잉', en: 'Following' },
  share: { ko: '공유', en: 'Share' },
  comments: { ko: '댓글 {n}개', en: '{n} comments' },
  commentsNone: { ko: '댓글', en: 'Comments' },
  guestbook: { ko: '방명록', en: 'Guestbook' },
  guestbookSign: { ko: '방명록 쓰기', en: 'Sign the guestbook' },
  guestbookOpen: { ko: '방명록 보기', en: 'Open guestbook' },
  guestbookPlaceholder: { ko: '한마디 남겨주세요', en: 'Leave a message' },
  guestbookSend: { ko: '남기기', en: 'Sign' },
  story: { ko: '{name}의 스토리', en: "{name}'s story" },
  next: { ko: '다음', en: 'Next' },
  page: { ko: '{n}페이지 중 {i}페이지', en: 'Page {i} of {n}' },
  itemOf: { ko: '{n}개 중 {i}번째', en: 'Item {i} of {n}' },
  submit: { ko: '보내기', en: 'Submit' },
  sent: { ko: '보냈어요', en: 'Sent' },
  failed: { ko: '실패했어요', en: 'Something went wrong' },
  required: { ko: '필수 항목이에요', en: 'This field is required' },
  close: { ko: '닫기', en: 'Close' },
  play: { ko: '재생', en: 'Play' },
  pause: { ko: '일시정지', en: 'Pause' },
  compareAt: { ko: '정가', en: 'was' },
  verified: { ko: '인증됨', en: 'Verified' },
  addToCart: { ko: '장바구니 담기', en: 'Add to cart' },
  book: { ko: '예약하기', en: 'Book' },
  reaction_like: { ko: '좋아요', en: 'Like' },
  reaction_love: { ko: '사랑해요', en: 'Love' },
  reaction_wow: { ko: '놀라워요', en: 'Wow' },
  reaction_fire: { ko: '최고예요', en: 'Fire' },
  reaction_clap: { ko: '박수', en: 'Clap' },
  partUnavailable: { ko: '이 부분을 표시할 수 없어요', en: "This part can't be shown" },
  siteUnavailable: { ko: '이 사이트를 표시할 수 없어요', en: "This site can't be shown" },
  updateApp: { ko: 'WEBSTER를 업데이트해 주세요', en: 'Update WEBSTER to view this site' },
  selectPlaceholder: { ko: '선택하세요', en: 'Select…' },
  ended: { ko: '종료', en: 'Ended' },
  previous: { ko: '이전', en: 'Previous' },
  openViewer: { ko: '크게 보기', en: 'Open viewer' },
} as const satisfies Record<string, Record<UiLang, string>>;

export type UiStringKey = keyof typeof STRINGS;

export function t(key: UiStringKey, lang: UiLang, params: Record<string, string | number> = {}): string {
  let s: string = STRINGS[key][lang];
  for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}
