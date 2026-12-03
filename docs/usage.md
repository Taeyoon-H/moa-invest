# 사용 가이드

## 확장 설치와 계좌 연결

Chrome 141 이상에서 `chrome://extensions`의 개발자 모드를 켜고 **압축해제된 확장 프로그램 로드**에서 `browser_extension`을 선택합니다. 확장 아이콘에서 사이드 패널 또는 새 탭을 열고 **API 키 설정**에 토스증권 Open API 인증 정보를 입력합니다. 연결 확인에는 계좌 조회만 사용합니다.

키를 변경하면 실주문이 꺼지고 이전 미리보기가 만료됩니다. 계좌 확인에 실패하면 이전 키를 유지합니다. 실주문을 다시 켠 후 새 미리보기를 만드세요. 확장을 업데이트하거나 Chrome을 다시 시작한 뒤에도 저장한 키와 주문 기록을 사용할 수 있습니다.

## 이전 PC 도구에서 전환

기존 서버·CLI의 진행 중인 주문을 중단하고 토스증권에서 접수 결과를 확인한 뒤 서버를 종료하세요. 두 프로그램의 중복 주문 차단 범위는 서로 독립적입니다. 브라우저는 Windows 저장 키와 SQLite 기록을 가져오지 않습니다. 확장에 키를 다시 등록하세요.

이전 기록을 보려면 기존 설치 폴더와 데이터 경로를 보관하세요. 그 폴더에서 `python -m toss_fractional batch-history`로 분할 주문 기록을 확인할 수 있습니다. 이전 버전에서 등록한 Windows 연결 도구는 이전 설치본의 `Uninstall.cmd` 또는 `python scripts/install_native_host.py --uninstall`로 해제할 수 있습니다.

## 분할 방식

| 방향 | 입력 | 실제 API 요청 |
| --- | --- | --- |
| 매수 | 총금액 | `$9` 금액 주문 반복 + 마지막 잔액 |
| 매수 | 총수량 | 미리보기 현재가 × 수량을 센트 단위 올림한 **고정 총금액**으로 환산 후 `$9`씩 금액 주문 |
| 매도 | 총금액 | `$9` 금액 주문 반복 + 마지막 잔액 |
| 매도 | 총수량 | 각 주문 직전 현재가로 `$9 / 현재가`를 소수점 6자리 내림하여 수량 주문. 마지막 주문은 남은 수량 |

예: 총 `$100` → `$9 × 11회 + $1` = 12건. 주가 `$200`에서 `0.1주` 매도 → `0.045주 + 0.045주 + 0.01주` 예상. 가격이 달라지면 매도 수량 분할 횟수도 달라집니다.

API는 소수점 **수량 매수**를 지원하지 않아 매수의 목표 수량은 예상치입니다. 총수량 매수는 최종 확인한 예산을 유지하며 실제 체결 수량을 보장하지 않습니다. 수량 매도는 전부 접수되면 요청 수량 합계가 목표와 같지만 접수는 체결 완료가 아닙니다.

## 주문 전송과 중단

미리보기 유효 시간은 120초입니다. 확장 작업자가 재시작되면 새 미리보기가 필요합니다. 시작과 각 전송 직전에 주문 가능 금액·수량을 재확인합니다. 진행 중인 주문은 주문 기록의 **남은 주문 중단**으로 멈추세요. 이미 접수된 주문의 실제 상태는 **토스증권 주문 내역**에서 확인하세요.

패널을 닫아도 전송이 계속될 수 있습니다. Chrome 종료·확장 재시작 후 남은 주문은 자동 재개되지 않습니다. 결과를 받기 전 중단된 주문은 **결과 확인 필요**로 표시하며 해당 계좌의 추가 전송을 차단합니다. 거절·중단 이전에 일부 주문이 접수될 수 있습니다.

## 개발자용 Python 모듈

기존 Python 모듈은 별도로 작동합니다. 환경 변수·Windows 자격 증명·SQLite 데이터 경로는 이 모듈에만 적용됩니다.

## 다른 Python 프로젝트에서 사용

```powershell
python -m pip install .
```

```python
from pathlib import Path
from toss_fractional import Settings, create_service
from toss_fractional.config import read_env

service = create_service(Settings.from_env(read_env(Path("path/to/.env"))))
preview = service.preview_batch(
    "AAPL", "100.00", account_seq="your-account-seq",
    side="BUY", basis="AMOUNT",  # SELL, QUANTITY도 지원
)
# 여기까지는 읽기와 로컬 미리보기 저장만 수행합니다.

# 사용자가 미리보기를 확인하고 실주문 모드를 활성화한 후에만 호출:
# result = service.start_batch(
#     preview["batchId"],
#     acknowledged=user_acknowledged,
#     background=False,  # 완료/중단까지 현재 호출에서 실행
# )
# status = service.batch_status(preview["batchId"])
# service.stop_batch(preview["batchId"])
```

`FractionalTradeService(broker, settings, store, interval=0.5)`로 브로커·저장소를 주입할 수 있습니다. `start_batch(background=True)` 기본값은 백그라운드 스레드이므로 호출한 프로세스를 유지해야 합니다. CLI는 `background=False`를 사용합니다. 같은 계좌를 여러 프로세스에서 다루면 동일한 `TOSS_DATA_DIR`을 지정해 중복 방지 상태를 공유하세요. 다른 프로그램이 보내는 주문까지 조율하지는 않습니다.

## 명령행

```powershell
python -m toss_fractional setup
python -m toss_fractional holdings --account ACCOUNT_SEQ
python -m toss_fractional batch-preview AAPL 100 --side BUY --basis AMOUNT --account ACCOUNT_SEQ
python -m toss_fractional batch-preview AAPL 0.1 --side SELL --basis QUANTITY --account ACCOUNT_SEQ
python -m toss_fractional batch-history
python -m toss_fractional batch-status BATCH_ID
python -m toss_fractional batch-stop BATCH_ID
python -m toss_fractional orders --account ACCOUNT_SEQ --status OPEN
```

미리보기 유효 시간은 120초입니다. 실주문 모드에서 `--acknowledge`를 주어야 시작합니다. 기존 호출자와의 호환을 위해 `--confirm` 인수는 선택적으로 남아 있으며, 전달한 경우에만 일치를 검사합니다.

```powershell
python -m toss_fractional batch-start BATCH_ID --acknowledge
```
