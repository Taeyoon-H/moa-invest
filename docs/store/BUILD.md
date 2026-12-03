# 확장 ZIP 만들기

저장소 루트에서 `python scripts/build_release.py`를 실행하면 `dist/moa-chrome-1.0.0.zip`과 `dist/SHA256SUMS.txt`가 생성됩니다. Python은 개발자 패키징에 사용합니다. 사용자 설치는 ZIP을 풀고 Chrome에서 해당 폴더를 로드하면 끝납니다.

빌더는 확장 ID, 호스트·권한과 공개 대상 파일 목록을 검증합니다. 소스·빌드 입력이 같으면 동일한 ZIP을 생성합니다.

Chrome 실행 파일 경로를 `MOA_CHROME`에 지정한 뒤 `node --test tests/chrome-smoke.mjs`를 실행하면 임시 프로필에서 설치와 모의 주문을 점검합니다. 압축 해제한 ZIP을 검증할 때는 해당 폴더 경로를 `MOA_EXTENSION`에 지정합니다.
