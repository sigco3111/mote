# 모트 (MOTE)

[한국어판 플레이](https://sigco3111.github.io/mote/) · [원작 플레이](https://lab.edizegemercan.com/play/mote/) · [원작 영상](https://lab.edizegemercan.com/posts/mote/#film) · [원문 README](README.en.md)

브라우저 안에 살아 숨 쉬는 작은 행성입니다. 땅 위를 걷다가 날아오르고, 운석을 떨어뜨리거나 화산과 블랙홀을 만들 수 있습니다. 잔치에 등불을 띄워도 좋고, 폐허가 되면 시간을 되감아 마을을 다시 세울 수도 있습니다.

## 플레이 방법

| 입력 | 동작 |
| --- | --- |
| `W A S D` 또는 방향키 / `Shift` | 걷기 / 달리기 |
| `Space` / `C` | 점프, 길게 누르면 비행 / 하강 |
| 왼쪽 클릭 | 선택한 능력 사용. 회오리·폭풍·블랙홀·지형 빚기는 길게 누르기 |
| 오른쪽 또는 휠 버튼 드래그 / `G` | 시점 이동 / 조준한 곳으로 이동 |
| 휠 또는 `Z` | 지상과 우주 사이 시점 이동 |
| `1`–`0` 또는 `Q` / `E` | 운석·화산·회오리·폭풍·파도·블랙홀·생명·되감기·축제·지형 빚기 선택 |
| `T` + 휠 또는 `[` / `]` | 능력 크기 조절 |
| `F` / `M` / `H` | 전체 화면 / 소리 / UI 숨기기 |
| `P` / `V` / `R` | 사진 / 짧은 영상 / 처음으로 돌아가기 |

휴대폰에서는 왼쪽 엄지로 이동하고 오른쪽 엄지로 시점을 돌립니다. 큰 버튼을 누르면 화면 중앙을 겨냥해 능력을 씁니다. 데스크톱과 터치 화면의 조작 안내를 각각 한글로 옮겼습니다. 메뉴, 능력 이름과 설명, 접근성 레이블, 캡처와 오류 메시지도 한글로 표시합니다.

## 원작 게임 화면

![호숫가에서 바라본 운석 충돌, 원작 제공 화면](docs/impact.jpg)

| 밤 축제 | 블랙홀 |
| --- | --- |
| ![마을 위의 등불과 불꽃, 원작 제공](docs/festival.jpg) | ![블랙홀이 경관을 휘게 만드는 장면, 원작 제공](docs/black-hole.jpg) |

## 실행 환경과 주소 옵션

WebGL2, 부동소수점 렌더 타깃(`EXT_color_buffer_float`), 드로우 버퍼 8개가 필요합니다. 3D 화면이 나오지 않으면 브라우저 그래픽 가속을 켜거나 다른 기기에서 열어 보세요. `?q=low&lean`은 그래픽 부담을 줄이고, `?play`는 제목을 건너뜁니다. `?info`는 현재 그래픽 진단을 표시합니다.

```sh
npm ci
npm run dev
npm run build
npm test
```

Node.js 22.18 이상을 권장합니다. WebGL2와 Web Audio로 지형, 건물, 물, 동작과 소리를 모두 코드에서 만들며, 게임 본체는 `dist/index.html` 한 파일입니다. 서버나 API가 필요하지 않습니다.

## 원작과 라이선스

원작은 [Ediz Ege Mercan의 MOTE](https://github.com/EddizEge/mote)이며, 이 저장소는 비공식 한국어판입니다. [MIT 라이선스](LICENSE)와 [제3자 코드 고지](THIRD_PARTY_NOTICES.md)를 보존했습니다. [Hash without Sine의 Shadertoy 원본](https://www.shadertoy.com/view/4djSRW)은 Dave Hoskins의 작업으로, MIT 표기는 MOTE의 제3자 고지를 따릅니다. 자세한 구현 설명, 영상 및 전체 크레딧은 [원문 README](README.en.md)를 참고하세요.
