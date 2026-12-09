# Kiểm chứng đấu giá ngược dựa trên SEAL bằng Tamarin: báo cáo tổng hợp

Báo cáo này tổng hợp toàn bộ công việc kiểm chứng hình thức giao thức đấu giá kín SEAL bằng Tamarin Prover: mô hình, các tính chất đã chứng minh, những gì Tamarin phát hiện về giao thức, quá trình làm cho chứng minh kết thúc, các giới hạn, và việc còn lại.

- Mô hình: `tamarin/auction.spthy` (đấu giá ngược), oracle: `tamarin/oracle.py`. Mô hình đấu giá xuôi được giữ ở `tamarin/seal_auction.spthy`.
- Giao thức được mô hình: bản triển khai trong repo này (reverse auction, giá thấp nhất thắng, purchaser trả giá đó cho người thắng; chỉ dùng Stage 2, vị trí ảo `j = 0`; cách mã hóa của SBRAC: `x·R` là 0-cryptogram, `x·Y` là 1-cryptogram). Chi tiết giao thức ở `instructions.MD`.
- Mô hình được xây dựng và chứng minh trước cho đấu giá xuôi (T1–T6 và rà soát, mục 7). Mô hình đấu giá ngược có được bằng cách hoán đổi `bit0`/`bit1` (mục 2.5), và mọi lemma đã được chứng minh lại.
- Phân tích Tamarin có phù hợp với SEAL hay không (ưu, nhược điểm) ở `secure_analyst.md`. Báo cáo này chỉ ghi kết quả.
- Cập nhật: 2026-12-08.

---

## 1. Tóm tắt

**Kết quả chính** (`n = 4` bidder, `c = 3` bit):

1. **Correctness với bidder gian lận:** giá công bố luôn là giá thầu thấp nhất đã commit, kể cả khi `n − 2 = 2` bidder gian lận và thông đồng. Mọi người claim thắng hợp lệ đều giữ giá thấp nhất.
2. **Privacy của giá thua:** với 2 bidder trung thực, colluder không phân biệt được bidder trung thực nào giữ giá thua nào, kể cả vị trí họ rời cuộc đua (observational equivalence, đã chứng minh).
3. **Giới hạn thông đồng là chặt:** với chỉ 1 bidder trung thực, Tamarin tìm ra tấn công qua phép triệt tiêu của AV-net. Đúng như SEAL nói: cần ít nhất 2 bidder trung thực.
4. **Accountability:** mọi đình trệ (một vòng hoặc giai đoạn reveal) đều quy được cho một bidder gian lận, và không bao giờ phạt bidder trung thực. Khi reveal bị kẹt, luôn có một bidder gian lận giữ giá thấp nhất đã không phản hồi.
5. **Fairness:** mọi bit của mọi giá thầu đều được commit trước khi kết quả đầu tiên `T_1` công khai.
6. **Bí mật của khóa:** adversary không bao giờ biết khóa `x` và randomness `α` của bidder trung thực, và chỉ biết `r` sau khi chủ của nó reveal.

**Phát hiện về giao thức:**

- Giai đoạn reveal của SEAL có lỗ hổng: nếu người thắng không reveal, không ai bị blame được. Đề xuất π_lose để vá.
- Mọi giai đoạn cần deadline, nếu không một bidder gian lận có thể đóng băng cuộc đấu giá. Đã hiện thực trong `Auction.sol` (E1–E3).

**Trạng thái hiện tại:**

- Mô hình đấu giá ngược, chạy ngày 2026-12-08 (hai lemma song song):
  - T3: 42/42 verified, khoảng 13 phút;
  - ACCOUNT: 55/55 verified, khoảng 23 phút;
  - PRIVACY: equivalence verified, `ONE_HONEST` ra tấn công, đối chứng `NO_CANCEL` verified.
- Mọi lemma có đúng số bước như trên mô hình đấu giá xuôi (chạy đủ ngày 2026-12-03: T3 42/42, ACCOUNT 55/55).

---

## 2. Phạm vi và cách tiếp cận

### 2.1 Mô hình hóa giao thức, không mô hình hóa hợp đồng

SEAL giả định một bulletin board công khai, có xác thực, chỉ ghi thêm. Tamarin chỉ mô hình hóa lớp này:

- Bidder đăng thông điệp lên kênh công khai, gắn với danh tính.
- Một rule **public verifier** kiểm tra mỗi proof với dữ liệu đã có trên board, tính `T_j`, `←j` và giá, rồi ghi kết quả thành action fact.
- Adversary thấy mọi thứ và điều khiển thứ tự thông điệp.

Không mô hình hóa: deposit, `settle`/`finalize`, gas, cách lưu trữ (`Q`/`S`, `ε` dạng hash), revert, thứ tự giao dịch, quy tắc "claim hợp lệ đầu tiên thắng". Thay vào đó, verifier bỏ qua thông điệp không hợp lệ, và lemma về người thắng áp dụng cho mọi người claim hợp lệ.

### 2.2 Kích thước

| Tham số | Giá trị | Ghi chú |
|---|---|---|
| Số bidder `n` | 4 | `B1`, `B2` trung thực; `B3`, `B4` gian lận, mọi khóa, bit và thông điệp do adversary chọn. Đây là mức thông đồng tối đa `n − 2` mà SEAL cho phép. |
| Số bit `c` | 3 (T1–T2: 4) | Giá thầu 3 bit. Với hai bidder gian lận, các lemma về phép tổng không kết thúc ở `c = 4`, nên giảm xuống `c = 3`. Phương án lùi `n = 3` không cần dùng. |

### 2.3 Ba biến thể trong một file

| Biến thể | Cờ | Nội dung |
|---|---|---|
| T3 (mặc định) | không | Correctness, người thắng, completeness, fairness, bí mật của khóa (trace lemma) |
| ACCOUNT (T5) | `-D=ACCOUNT` | Mô hình T3 cộng deadline, blame và π_lose. Mọi lemma T3 được chứng minh lại trong biến thể này. |
| PRIVACY (T4) | `--diff -D=PRIVACY` | Mô hình rút gọn cho observational equivalence. Biến thể phụ `-D=ONE_HONEST` và `-D=NO_CANCEL`. |

### 2.4 Các phép trừu tượng

Builtin Diffie-Hellman của Tamarin không có phép cộng điểm có triệt tiêu, nên phép tổng AV-net không mô hình trực tiếp được. Đại số AV-net (`Σ x_ij·Y_ij = O`) do test TypeScript kiểm tra.

| Đối tượng | Trong mô hình | Cách kiểm tra |
|---|---|---|
| Commitment `ε_ij` | `com(p, alpha)` | không có destructor, nên binding và hiding |
| Cryptogram `b_ij` | `cg(d, x, r)` | term mờ (opaque); `cg(bit0, …)` là `x·R`, `cg(bit1, …)` là `x·Y` |
| `d = p ∨ s` (bidder trung thực) | `or2(p, s)`, hàm private | `or2(bit0, y) = y`, `or2(bit1, y) = bit1` |
| π_key, π_0 | proof term `zkKey(V, x0, r0)` | rule `DRegister` pattern-match; adversary phải biết `x0`, `r0` |
| π_bit + π_key (`j ≥ 1`) | proof term `zkCom(V, j, p, alpha, x, r)` | rule `DCommit0/1` pattern-match `com(bit0, a)` / `com(bit1, a)` |
| π_ij (mỗi vòng) | proof lý tưởng, không có term | rule `Check` tự dựng statement từ dữ liệu của mình và chấp nhận khi nó đúng (restriction `RoundProof`) |
| Phép tổng vị trí `j` | multiset `'z' + e(d_1j) + … + e(d_4j)` | `TallyDone1` khi toàn `e(bit1)`, `TallyDone0` khi có `e(bit0)` (`T_j = AND`) |
| Reveal của người thắng | `chk(b, r)` | `chk(cg(bit0, x, r), r) = ok` (người thắng giữ `x·R`), kiểm tra với `b_ij*` của chính người claim |
| π_lose | proof lý tưởng | rule `LoseCheck` chấp nhận khi `b_ij*` của chính `V` là 1-cryptogram `x·Y` |

**Khả năng đại số của colluder (`AVnetCancel`).** `cg` mờ che mất một khả năng thật: ai biết `x_kj` của mọi bidder trừ `V_i` thì tính được cryptogram triệt tiêu `x_ij·Y_ij` (1-cryptogram) của `V_i` và so với `b_ij` đã đăng. Rule `AVnetCancel` mô hình khả năng này trong biến thể PRIVACY.

### 2.5 Từ đấu giá xuôi sang đấu giá ngược

- Trong đấu giá ngược, bidder còn trong cuộc đua có bit 0 nộp `x·R` (không triệt tiêu), mọi bidder khác nộp `x·Y`. Gọi `x·R` là 0-cryptogram (như SBRAC) thì `d_ij = p_ij ∨ d_i(←j)` với `d_i0 = 0`, `T_j = AND_i d_ij` là bit `j` của giá thấp nhất, vị trí quyết định khi `T_j = 0`. Công thức các proof giữ nguyên; chỉ bit mà phép kiểm tra `ε` mong đợi ở nhánh 1 và 2 của π_ij đổi chỗ.
- Trong mô hình symbolic, `bit0` và `bit1` chỉ là hai hằng khác nhau. Hoán đổi chúng trên toàn bộ mô hình đấu giá xuôi (rule, phương trình, restriction, lemma) cho ra đúng mô hình đấu giá ngược, và giữ nguyên cấu trúc mọi chứng minh.
- Tên gắn với giá trị bit được đổi theo: `and2` → `or2`; `Commit0`↔`Commit1`, `DCommit*`, `TallyDone*`, `DPost*`; `tally_one`↔`tally_zero`, `alive_3_one`↔`alive_3_zero`, `lost_final1`↔`lost_final0`; `winner_one` → `winner_zero`; `DZero` → `DOne`; `upper_k` → `lower_k`; `*max*` → `*min*`. Oracle chọn `lower_*` giống `upper_*`.
- Lần chạy cụ thể đổi theo: `executable` dùng giá thầu `001, 100, 010, 110`, đạt `Price(001)` và `Winner(B1)`; `exec_reveal_stall` dùng `010, 100, 001, 110`, `B3` giữ giá thấp nhất.
- Kết quả: mọi lemma có đúng số bước như trên mô hình đấu giá xuôi (ví dụ `executable` 157, `lower_3` 518, `stuck_is_real` 10736).

---

## 3. Kết quả theo tính chất

Thời gian là thời gian thực của từng lần chạy trên mô hình đấu giá ngược (hai lần chạy song song, mỗi lần 2 nhân, 4 GB), gồm khoảng 25 s precomputation. "o" là oracle `tamarin/oracle.py`, "d" là heuristic mặc định `S`.

### 3.1 Correctness và người thắng (T3)

| Tính chất | Lemma | Kết quả |
|---|---|---|
| Không giá thầu đã commit nào (trung thực hay gian lận) nhỏ hơn giá | `lower_1`, `lower_2`, `lower_3` | verified; 129, 238, 518 bước; 32–43 s |
| Giá là một giá thầu đã commit | `price_attained` | verified, 86 bước, 29 s |
| Người claim hợp lệ giữ giá thấp nhất; sao chép `r` của người khác không giúp được | `winner_is_min` | verified, 342 bước, 42 s |
| Mọi thông điệp của bidder trung thực được chấp nhận (completeness) | `honest_accepted` | verified, 358 bước, 37 s |
| Một lần chạy đầy đủ với 2 bidder gian lận đạt giá và người thắng | `executable` | verified, 157 bước, 177 s |
| Cryptogram của bidder gian lận có thể được chấp nhận | `exec_dishonest_accepted` | verified, 35 bước, 30 s (heuristic mặc định) |

"Giá là min" được tách thành `lower_k` (phần 1) và `price_attained` (phần 2), vì một lemma có kết luận dạng tuyển khiến Tamarin phân nhánh ngay từ đầu.

Lần chạy đủ trên mô hình đấu giá ngược: 42 lemma T3 (37 lemma của T3, gồm 31 lemma phụ, cộng 5 lemma ở mục 3.4), 42 verified, khoảng 13 phút. Ghi chú lịch sử (mô hình đấu giá xuôi, 2026-12-03): với các lemma có số liệu cũ để so sánh (`upper_*`, `price_attained`, `winner_is_max`, `honest_accepted`, `round_history`, `tally_*`), số bước giống hệt trước khi thêm rule `Committed`; riêng `executable` tăng từ 137 lên 157 bước. Trong ACCOUNT, hai lemma exists-trace cũng cần thêm bước (`exec_round_stall` 19 → 27, `exec_reveal_stall` 132 → 151), vì vết phải chứa thêm các commitment.

`exec_dishonest_accepted` là lemma sanity (exists-trace). Sau khi thêm rule `Committed`, cổng `!Committed` buộc `B3` phải commit cả ba bit trước khi được chấp nhận. Phiên bản cũ chỉ cố định commitment ở vị trí 1, nên Tamarin phải tự tìm hai commitment còn lại, và lemma timeout ở 300 s và 600 s. Phiên bản hiện tại cố định cả ba commitment (`DCom`, `BidBit`) và cryptogram được nộp (`DSub`), giống `executable`. Việc này chỉ thay đổi phát biểu của lemma, không thay đổi model: không thêm restriction, nên các lemma all-traces vẫn xét mọi hành vi của bidder gian lận.

Trước đó, T2 đã chứng minh correctness cho trường hợp chỉ có bidder trung thực ở `c = 4` (42 lemma, mỗi lemma dưới 2 phút; chậm nhất `upper_4` 2704 bước, 111 s).

**Cấu trúc chứng minh.** Tamarin không có quy nạp theo vị trí bit, nên chứng minh correctness của SEAL được tách thành chuỗi lemma `[reuse]`, mỗi lemma về một bước:

| Nhóm lemma | Nội dung | Tương ứng trong lập luận của SEAL |
|---|---|---|
| `check_in_race`, `check_out` | trong cuộc đua `d = p`; đã thua thì chỉ chấp nhận `d = 0` | soundness của π_ij |
| `round_bit`, `round_bidbit` | bit dùng ở vòng `j` là bit đã commit | ràng buộc `b_ij` ↔ `ε_ij` |
| `status_*` | `d_i0 = 1`; cập nhật trạng thái sau vị trí quyết định | `d_ij = p_ij ∧ d_i(←j)` |
| `tally_*`, `step_*` | `T_j = AND_i d_ij`; `T_j` chỉ được tính khi đủ 4 bidder | tính đúng của AV-net (trừu tượng) |
| `in_race_k`, `race_k` | còn trong cuộc đua ở vòng `k` khi và chỉ khi tiền tố giá thầu bằng `T_1 … T_{k−1}` | bất biến cốt lõi |
| `alive_k`, `winner_one` | luôn còn ít nhất một bidder trong cuộc đua | giá đạt được bởi một giá thầu thật |
| `lower_k`, `price_attained` | giá là min | định lý correctness |

### 3.2 Privacy của giá thua (T4)

Mô hình T3 đầy đủ không kết thúc ở chế độ diff, nên privacy dùng một mô hình rút gọn, tái sử dụng kết quả T3 cho verifier:

- Bidder trung thực đăng commitment và cryptogram đúng như giao thức, với `p` và `d` là term `diff`.
- Colluder đóng góp bit tùy ý vào phép tổng ở mọi vị trí. Đây là adversary **mạnh hơn** giao thức (bao gồm mọi bit verifier chấp nhận và hơn thế), nên kết quả cũng đúng với adversary thật.
- Vòng của bidder trung thực không bị chặn theo `T_{j−1}`, nên adversary có thể thấy cryptogram sớm hơn. Điều này chỉ thêm hành vi.

Thiết lập: `H1` bid `diff(101, 010)` và `H2` bid `diff(010, 101)`, tức là hoán đổi hai giá thua (công thức hoán đổi chuẩn của vote privacy). Một colluder giữ giá thấp nhất, nên giá và người thắng giống nhau ở hai bên.

| Lần chạy | Kết quả | Thời gian |
|---|---|---|
| 2 bidder trung thực, hoán đổi | `Observational_equivalence` verified, 13149 bước | 75 s |
| `-D=ONE_HONEST` (3 colluder) | falsified, tấn công 8 bước qua `AVnetCancel_B1` | 5 s |
| `-D=ONE_HONEST -D=NO_CANCEL` (đối chứng) | verified, 11761 bước | 51 s |
| `priv_executable`, cả hai biến thể | verified ở cả hai bên, 8 bước | 3–4 s |

Ý nghĩa:

- Với 2 bidder trung thực, colluder không biết bidder trung thực nào giữ giá thua nào, cũng không biết mỗi người rời cuộc đua ở `j = 1` hay `j = 2`.
- Với 1 bidder trung thực, colluder dựng lại 1-cryptogram `x·Y` của `H1` và so với cryptogram đã đăng, nên biết `H1` còn trong cuộc đua hay không ở mỗi vòng.
- Lần chạy đối chứng cho thấy tấn công đến từ phép triệt tiêu AV-net, không phải từ phép trừu tượng.
- Với 2 bidder trung thực, rule `AVnetCancel` không bao giờ bắn được (adversary không có khóa của bidder trung thực còn lại). Kết quả privacy không phải do bỏ rule này đi.

### 3.3 Accountability (T5, `-D=ACCOUNT`)

Mô hình T3 cộng deadline, blame và π_lose:

- Rule `Deadline(j)` bắn được khi vòng `j` đã mở. Sau đó `RoundTimeout` ghi `Stuck(j)` và `Blame(V, j)`.
- Hợp đồng được biểu diễn bằng restriction: `LateRound` (không nhận sau deadline), `RoundBlame` (chỉ blame bidder không có submission được chấp nhận).
- Giả định `honest_responsive`: bidder trung thực gửi kịp trước deadline.
- Giai đoạn reveal: mỗi bidder phải reveal `r_ij*` hoặc gửi π_lose (chứng minh `b_ij*` là 1-cryptogram `x·Y`). Nếu đến deadline chưa ai thắng, `RevealTimeout` blame bidder không làm việc nào.

| Lemma | Ý nghĩa | Kết quả |
|---|---|---|
| `exec_round_stall` | một vòng có thể bị kẹt, bidder trung thực được chấp nhận, `B3` bị blame | verified, 27 bước, 66 s |
| `exec_reveal_stall` | người thắng gian lận không reveal, 3 người thua dùng π_lose, `B3` bị blame | verified, 151 bước, 518 s |
| `honest_never_blamed` | không bao giờ blame bidder trung thực | verified, 78 bước, 34 s |
| `round_stall_attributable` | vòng bị kẹt luôn blame một bidder gian lận không có submission | verified, 13 bước, 37 s |
| `stuck_is_real` | vòng bị blame thật sự không thể hoàn thành | verified, 10736 bước, 204 s |
| `lose_sound` | người thắng không thể giả vờ thua bằng π_lose | verified, 2 bước, 34 s |
| `not_all_lost` | không phải mọi bidder đều chứng minh được là thua | verified, 22 bước, 33 s |
| `reveal_stall_attributable` | reveal bị kẹt luôn blame một bidder gian lận | verified, 26 bước, 33 s |
| `lost_tallied`, `lost_final1`, `lost_final0` | helper cho π_lose | verified, 25 bước mỗi lemma, 32–35 s |

Lần chạy đủ trên mô hình đấu giá ngược: 55 lemma (35 lemma T3, 11 lemma accountability, 9 lemma mới ở mục 3.4), tất cả verified, khoảng 23 phút. Lịch sử (mô hình đấu giá xuôi): trước khi thêm các lemma của mục 3.4, 46 lemma, khoảng 17,5 phút.

Liveness ("cuộc đấu giá luôn kết thúc") không phải trace property. Mô hình chứng minh dạng gần nhất: mọi đình trệ đều quy được cho bidder gian lận, và có thể kết thúc (`executable`).

### 3.4 Bổ sung sau khi rà soát theo manual của Tamarin (2026-12-03)

Các tính chất được rà soát lại theo chương *Property specification* và *Accountability* của manual Tamarin. Có ba bổ sung (chi tiết rà soát ở `note.md`, mục cuối). Số liệu dưới đây lấy từ lần chạy đủ trên mô hình hiện tại; lemma fairness và bí mật nằm trong cả T3 lẫn ACCOUNT (số liệu của T3), lemma về giai đoạn reveal chỉ có trong ACCOUNT.

**Fairness: giá thầu cố định trước vòng đầu tiên.**

- Giống hợp đồng (`addBidder` commit mọi bit trong một giao dịch, vòng 1 chỉ mở sau khi đăng ký xong), mô hình chỉ chấp nhận thông điệp của một vòng sau khi bidder đã commit toàn bộ giá thầu: rule `Committed` cấp `!Committed(V)` khi cả ba bit đã commit, và `Check` yêu cầu `!Committed(V)`.
- Các lemma dưới đây chứng minh không giá thầu nào thay đổi được một khi kết quả bắt đầu được công khai.

| Lemma | Ý nghĩa | Kết quả |
|---|---|---|
| `committed_check` | vòng của bidder chỉ được chấp nhận sau khi toàn bộ giá thầu đã commit | verified, 50 bước, 31 s (o) |
| `committed_bits` | mọi bit được commit trước thời điểm đó | verified, 410 bước, 39 s (o) |
| `bids_fixed` | mọi bit của mọi giá thầu đều commit trước khi `T_1` công khai | verified, 26 bước, 30 s (o) |

**Bí mật của khóa (mẫu secrecy của manual).**

| Lemma | Ý nghĩa | Kết quả |
|---|---|---|
| `honest_secret_keys` | adversary không bao giờ biết `x_ij`, `α_ij` của bidder trung thực | verified, 53 bước, 41 s (o) |
| `honest_secret_r` | adversary chỉ biết `r_ij` sau khi chủ của nó reveal | verified, 61 bước, 39 s (o) |

Bản thân bit giá thầu không phát biểu được bằng secrecy, vì `bit0`/`bit1` là hằng công khai. Đó là lý do privacy của giá thầu phải dùng equivalence (mục 3.2).

**Giai đoạn reveal: người thắng bị ẩn (ACCOUNT).**

- `reveal_stall_attributable` chỉ chứng minh rằng bidder bị blame là gian lận; đó có thể chỉ là một người thua lười. Câu trong tài liệu "blame rơi vào người thắng đã giấu reveal" chưa được chứng minh.
- Bổ sung:

| Lemma | Ý nghĩa | Kết quả |
|---|---|---|
| `min_holder_exists` | helper, bản `[reuse]` của `price_attained` | verified, 278 bước, 41 s (d) |
| `min_not_lost` | người giữ giá thấp nhất không thể có `Lost` | verified, 82 bước, 38 s (d) |
| `reveal_stall_min_holder` | khi reveal bị kẹt, luôn có một bidder gian lận giữ giá thấp nhất mà không reveal và không gửi π_lose | verified, 32 bước, 32 s (d) |
| `honest_min_wins` | bidder trung thực giữ giá thấp nhất luôn thắng trước deadline reveal; π_lose không dùng được để biến họ thành người thua | verified, 4 bước, 32 s (d) |

`honest_min_wins` dựa trên giả định `honest_responsive_reveal`.

**Không chứng minh được: `winner_authentic`** (non-injective agreement theo phân cấp của Lowe: `Winner(V)` với `V` trung thực chỉ xảy ra sau khi `V` reveal).

- Timeout ở 300 s và 600 s với cả hai heuristic.
- Thử tách thành helper: `final_honest_r` verified (2548 bước, 180 s), `claim_final` verified (20 bước, nhưng 343 s), `claim_honest_r` timeout. Mọi bước chứng minh liên quan đến rule `Claim` đều rất chậm (input của adversary, restriction `Equality` trên `chk`, chuỗi trạng thái verifier phía sau `!Final`).
- Đã bỏ. Lập luận bằng tay (ghi trong comment của mô hình): claim hợp lệ cần `r` với `chk(b, r) = ok`, trong đó `b` là cryptogram của chính `V` tại `j*`, nên adversary phải biết `r` bí mật của bidder trung thực, và theo `honest_secret_r` điều đó chỉ xảy ra sau khi `V` reveal.

**Các mẫu của manual không áp dụng:**

- injective agreement: chỉ có một phiên đấu giá; phát lại claim của cùng `V` không gây hại;
- perfect forward secrecy: không có khóa dài hạn, mọi khóa đều mới cho từng cuộc đấu giá;
- aliveness, weak agreement: yếu hơn non-injective agreement.

---

## 4. Phát hiện về giao thức

1. **Exclusive-privacy cần ít nhất 2 bidder trung thực**, như SEAL nói. Tamarin tìm ra tấn công với `n − 1` colluder và chứng minh privacy với `n − 2`.
2. **Giai đoạn reveal có lỗ hổng ở chính giao thức.** Nếu người thắng không reveal, không ai bị blame được, vì privacy che mất danh tính người thắng. π_lose vá lỗ hổng này: mọi người thua tự chứng minh mình thua, `not_all_lost` cho thấy có người không làm được, và `reveal_stall_min_holder` cho thấy trong số đó luôn có một người giữ giá thấp nhất.
3. **Mọi giai đoạn cần deadline**, nếu không một bidder gian lận có thể đóng băng cuộc đấu giá và mọi deposit. Đã hiện thực (E1–E3).

Từ các phát hiện 2 và 3 có ba phần mở rộng, nay đã hiện thực trong hợp đồng, client và test:

- **E1:** deadline đăng ký và deadline mỗi vòng; `timeoutRegistration()` (hoàn tiền tất cả) và `timeoutRound()` (phạt bidder không gửi).
- **E2:** `proveLoss` (π_lose): Chaum-Pedersen chứng minh `b_ij* = x_ij*·Y_ij*`, tag `keccak256("LOSE")`. Reveal hai giai đoạn: π_lose chỉ được nhận sau hạn reveal (khi người thắng im lặng) và trước hạn π_lose.
- **E3:** `timeoutReveal()`, phạt bidder không reveal và không gửi π_lose.
- Ngoài mô hình: hạn `settle` và `timeoutSettle()` (purchaser không trả giá thắng thì bị phạt tiền cọc), rút tiền bằng `withdraw()`, deposit bị phạt chia đều cho các bidder không bị phạt.

Mô hình ACCOUNT là đặc tả cho E1–E3. Hợp đồng khớp với các restriction `LateRound`, `RoundBlame`, `LateReveal`, `LateLose`, `RevealStuckNoWinner`, `RevealBlame` (bảng đối chiếu trong `instructions.MD`, mục *Protocol extensions (E1–E3)*). Hợp đồng tách hạn reveal của mô hình thành hai hạn; mọi lần chạy của hợp đồng vẫn là một lần chạy của mô hình với hạn đặt ở hạn π_lose, nên các lemma accountability vẫn áp dụng.

---

## 5. Quá trình: làm cho Tamarin kết thúc

Công việc trong mục này được làm trên mô hình đấu giá xuôi (T1–T6 và rà soát); tên lemma và thời gian là của mô hình đó. Mô hình đấu giá ngược thừa hưởng toàn bộ qua phép hoán đổi bit (mục 2.5).

Phần lớn công sức không nằm ở việc mô tả giao thức (khoảng 20 rule), mà ở việc làm cho chứng minh kết thúc. Mỗi cách khắc phục thuộc một trong ba loại, và không loại nào làm thay đổi ngữ nghĩa giao thức:

- viết lại tương đương;
- thêm thông tin dư thừa vốn đã đúng;
- điều khiển tìm kiếm (oracle, `hide_lemma`, `[no_precomp]`), không ảnh hưởng đến tính đúng.

### 5.1 Các vấn đề chính và cách khắc phục

| Vấn đề | Nguyên nhân | Khắc phục | Hiệu quả |
|---|---|---|---|
| Phép tổng `n` bên làm precomputation không kết thúc (T1) | lý thuyết phương trình cần finite variant property | tổng từng cryptogram một; sau đó (T3) thành multiset `'z' + e(d_1) + …` | T3: `upper_1` từ timeout 400 s xuống 32 s |
| Hàm tổng công khai làm lộ bit | adversary dùng mọi hàm công khai | `and2` (nay là `or2`), `e` là hàm private | tránh "tấn công" không có thật |
| Nút trùng lặp (T1) | multiset rewriting giữ nhiều bản sao trạng thái | fact trạng thái mang `~id` tươi; `OnlyOnce(...)` | `executable` từ timeout 400 s xuống 23 s |
| Lemma tổng quát "tồn tại một price" | phân nhánh trên mọi bit giá thầu | `executable` dùng giá thầu cụ thể và cố định lựa chọn của bidder gian lận (`DKeys`, `DCom`, `DSub`) | |
| Restriction "bit là 0 hoặc 1" | phân nhánh ngay từ đầu | hai rule `Commit0`/`Commit1` | |
| Lemma có kết luận dạng tuyển | phân nhánh ngay từ đầu | tách thành `upper_k` (nay là `lower_k`) và `price_attained` | |
| `T_j` không được biết là một bit (T2) | `Tallied(j, t)` cho phép `t` tùy ý | tách `TallyDone0`/`TallyDone1` | precompute 65 s → 3 s |
| Bidder "nào đó" không được biết là `B1 … B4` | phải lần ngược toàn bộ lịch sử | premise dư thừa `!Slot(V)`, oracle giải nó trước | `alive_3_one`, `round_exists` từ timeout xuống 60 s, 7 s |
| Heuristic chọn sai goal | mở rộng lịch sử mọi bidder sau mỗi bước tổng | oracle `tamarin/oracle.py` theo tên lemma | |
| Quá nhiều lemma `[reuse]` | mọi lemma áp dụng vào mọi tổ hợp | `hide_lemma=…`, mỗi lemma chỉ thấy 1–6 lemma nó cần | giải quyết phần lớn timeout cuối của T2 |
| π_ij dạng proof term (T3) | source saturation không kết thúc khi có `In` | proof lý tưởng trong `Check` | |
| Tra cứu cryptogram cũ từ fact bền (T3) | mỗi lần tra phụ thuộc lần kiểm tra trước | trạng thái verifier tuyến tính `VState`/`VReady` | |
| Mô hình T3 ở chế độ diff (T4) | phải phản chiếu mọi rule ở hai bên | mô hình privacy rút gọn, diff dạng hoán đổi | từ không kết thúc xuống 74 s |
| π_lose dạng proof term (T5) | Tamarin tìm cách adversary biết `x` | proof lý tưởng | |
| Rule `Committed` (fairness) | precompute 64 tổ hợp nguồn của ba `!Reg` | `[no_precomp]` trên ba premise | precompute 206 s → 25 s |

### 5.2 Bài học

1. **Tìm nguyên nhân trước khi sửa mô hình.** Cách hiệu quả nhất là ghi lại danh sách goal Tamarin đưa cho oracle (bọc oracle bằng một script ghi log), chạy `--bound=N` để thấy tên các case precompute, hoặc đo thời gian các bản rút gọn của mô hình. Đoán mò thường không hiệu quả.
2. **Ở chế độ diff**, tránh phương trình trong các rule có output được kết hợp lại (variant nhân lên), và dùng diff dạng hoán đổi để các giá trị tổng hợp bằng nhau ở hai bên.
3. **Mô hình rất nhạy với thay đổi nhỏ.** Một premise dư thừa đổi một lemma từ timeout thành vài giây; một premise mới làm mọi lần chạy chậm thêm 3 phút. Thêm action label thì không đổi tập trace nên không làm mất chứng minh cũ; đổi premise hay conclusion thì phải chạy lại toàn bộ.
4. **Timeout chỉ là giới hạn trên**, không làm Tamarin nhanh hơn. Tăng timeout chỉ có ích khi thời gian thật nằm giữa hai mức; nếu một lemma bị kẹt vì cách tìm kiếm, cần đổi cách phát biểu hoặc tách helper.

---

## 6. Giới hạn và giả định

**Mô hình tin vào:**

- DDH hiding, NIZK soundness và zero-knowledge là hoàn hảo (symbolic).
- Hợp đồng cài đặt đúng bulletin board và verifier (kiểm tra bằng test Hardhat).
- Kích thước cố định `n = 4`, `c = 3`.
- Đại số AV-net `Σ x_ij·Y_ij = O` (kiểm tra bằng `test/protocol.test.ts`).

**Giới hạn của kết quả:**

- π_ij và π_lose là proof lý tưởng. Fiat-Shamir có ngữ cảnh và soundness của CDS cho π_ij được kiểm tra bằng `test/nizk.test.ts`; π_lose cũng được kiểm tra trong `test/nizk.test.ts`.
- Phép tổng trừu tượng hóa `Y_ij` và chỉ số bidder.
- Privacy chứng minh trên mô hình rút gọn: một cặp giá thua hoán đổi (`101`, `010`), colluder giữ giá thấp nhất. Việc ghép hai mô hình được lập luận, không được máy kiểm tra.
- Privacy là symbolic: `AVnetCancel` là khả năng đại số duy nhất của colluder được mô hình. Không chứng minh được rằng danh sách này là đầy đủ.
- Accountability: quy tắc blame của hợp đồng và tính phản hồi của bidder trung thực là restriction, không được chứng minh.
- `winner_authentic` (non-repudiation của claim) chỉ được lập luận bằng tay.

**Hai hướng mở rộng tùy chọn chưa làm** (từ rà soát):

- Privacy rộng hơn: trường hợp người thắng là bidder trung thực, và diff không hoán đổi (che giá trị giá thầu, không chỉ liên kết với bidder). Có nguy cơ không kết thúc như những lần thử đầu của T4.
- Viết lại accountability bằng lemma `account for` có sẵn của Tamarin, để chứng minh blame là tối thiểu và duy nhất thay vì giả định bằng restriction.

---

## 7. Lịch sử các bước

| Bước | Nội dung | Kết quả |
|---|---|---|
| T1 | Khung mô hình: hàm, phương trình, `Succ`, đăng ký trung thực, vòng tổng quát, phép tổng, `Price` | `executable` verified, 42 bước, 23 s |
| T2 | Correctness và completeness với bidder trung thực, `c = 4`; chuỗi lemma phụ, oracle, `hide_lemma` | 42 lemma verified, mỗi lemma dưới 2 phút |
| T3 | Bidder gian lận `D1`, `D2`; verifier kiểm tra proof; trạng thái verifier; phép tổng multiset; reveal; `c = 3` | 37 lemma verified, khoảng 12 phút |
| T4 | Mô hình privacy rút gọn | equivalence verified (74 s); tấn công với 1 bidder trung thực (5 s); đối chứng verified (57 s) |
| T5 | Biến thể ACCOUNT: deadline, blame, π_lose | 46 lemma verified, khoảng 17,5 phút |
| T6 | Tổng hợp kết quả, liệt kê E1–E3 | `instructions.MD` |
| Rà soát (2026-12-03) | Fairness, bí mật của khóa, người thắng bị ẩn; chạy lại toàn bộ | 9 lemma mới verified; `winner_authentic` bỏ; T3 42/42 (`exec_dishonest_accepted` cố định thêm commitment), ACCOUNT 55/55 |
| Đấu giá ngược (2026-12-08) | Mô hình forward đổi tên thành `seal_auction.spthy`; `auction.spthy` = hoán đổi `bit0`/`bit1` (mục 2.5); chạy lại toàn bộ | T3 42/42 (13 phút), ACCOUNT 55/55 (23 phút), PRIVACY như T4; số bước giống hệt bản forward |

---

## 8. Việc còn lại

1. **Cập nhật `instructions.MD`** cho phần còn thiếu từ đợt rà soát: rule `Committed`, các lemma mới, ghi chú `[no_precomp]`, lý do bỏ `winner_authentic`.
2. **Commit mô hình đấu giá ngược** `tamarin/auction.spthy` và `tamarin/oracle.py` (mô hình đấu giá xuôi `seal_auction.spthy` đã được commit).
3. Tùy chọn: hai hướng mở rộng ở mục 6.

---

## 9. Tái lập

- Tamarin 1.12.0, Maude 3.5.1, Apple M1 (8 nhân, 16 GB RAM).
- Luôn giới hạn tài nguyên: `nice -n 10`, `+RTS -N4 -M8G` (hoặc `-N2 -M4G` mỗi tiến trình khi chạy hai lemma song song), timeout cứng bằng `perl -e 'alarm shift; exec @ARGV' <giây> …` (mã thoát 142 là hết giờ). Chạy không giới hạn đã nhiều lần làm treo máy.
- Mỗi lần chạy chứng minh một lemma (`--prove=<lemma>`), thêm `--derivcheck-timeout=1`.

Mẫu lệnh:

```sh
perl -e 'alarm shift; exec @ARGV' 300 nice -n 10 \
  tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 \
  [--heuristic=o --oraclename=tamarin/oracle.py] [-D=ACCOUNT] \
  --prove=<lemma> tamarin/auction.spthy
```

- Privacy: `… --diff -D=PRIVACY [-D=ONE_HONEST [-D=NO_CANCEL]] --prove=Observational_equivalence tamarin/auction.spthy` (heuristic mặc định, dưới 2 phút).
- Heuristic cho từng lemma: phần lớn lemma T3 dùng oracle; `executable`, `tally_all` và phần lớn lemma ACCOUNT (gồm các lemma mới của giai đoạn reveal) dùng heuristic mặc định. Danh sách đầy đủ trong `list_t3.txt` / `list_acc.txt` và `instructions.MD`, mục *Running Tamarin*.
