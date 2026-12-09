# Kiểm chứng hình thức đấu giá ngược dựa trên SEAL bằng Tamarin

**Trạng thái:** tháng 12 năm 2026
**Mô hình:** `tamarin/auction.spthy`, đấu giá ngược (kèm oracle xếp hạng goal `tamarin/oracle.py`). Mô hình đấu giá xuôi được giữ ở `tamarin/seal_auction.spthy`.
**Công cụ:** Tamarin Prover 1.12.0, Maude 3.5.1

## 1. Tóm tắt

Chúng tôi xây dựng một mô hình symbolic trong Tamarin cho giao thức đấu giá kín dựa trên SEAL và chứng minh các tính chất bảo mật chính của nó. Đây là đấu giá ngược (mua sắm): giá thấp nhất thắng, và purchaser trả giá đó cho người thắng. Giao thức chỉ dùng Stage 2 của SEAL và thêm một vị trí quyết định ảo `j = 0`. Kích thước mô hình: 4 bidder, trong đó 2 bidder gian lận và thông đồng với nhau; giá thầu dài 3 bit.

Đấu giá ngược dùng cách mã hóa của SBRAC: hai cryptogram của AV-net đổi tên cho nhau, `x·R` là 0-cryptogram và `x·Y` là 1-cryptogram (mục 2.5). Mô hình được xây dựng và chứng minh trước cho đấu giá xuôi (giá cao nhất thắng, như SEAL). Mô hình đấu giá ngược có được từ đó bằng cách hoán đổi hai giá trị bit, và mọi chứng minh đã được chạy lại.

**Những gì đã chứng minh:**

| Tính chất | Kết quả |
|---|---|
| Correctness khi có thông đồng | Giá công bố luôn là giá thầu thấp nhất đã commit, kể cả khi có `n − 2 = 2` bidder gian lận thông đồng. |
| Người thắng | Mọi claim thắng hợp lệ đều đến từ một bidder giữ giá thấp nhất. Phát lại reveal của bidder khác không giúp được gì. |
| Completeness | Mọi thông điệp của bidder trung thực đều được chấp nhận. |
| Fairness | Mọi bit của mọi giá thầu đều được commit trước khi bit kết quả đầu tiên `T_1` được công khai. |
| Bí mật của khóa | Adversary không bao giờ biết khóa AV-net `x` hay randomness của commitment `α` của bidder trung thực. Adversary chỉ biết `r` sau khi chủ của nó reveal. |
| Privacy của giá thua | Với 2 bidder trung thực, các colluder không phân biệt được bidder trung thực nào giữ giá thua nào, cũng không biết mỗi người rời cuộc đua ở vòng nào (observational equivalence). |
| Giới hạn thông đồng là chặt | Với chỉ 1 bidder trung thực, Tamarin tìm ra một tấn công (8 bước) dựa trên phép triệt tiêu của AV-net, đúng như SEAL dự đoán. |
| Accountability | Mọi vòng bị kẹt hay giai đoạn reveal bị kẹt đều quy được cho một bidder gian lận. Bidder trung thực không bao giờ bị phạt. Khi reveal bị kẹt, luôn có một bidder gian lận giữ giá thấp nhất để phạt. |

**Phát hiện về giao thức:**

1. **Giai đoạn reveal của SEAL có lỗ hổng.** Nếu người thắng không bao giờ reveal thì không ai bị phạt được, vì privacy che giấu danh tính người thắng. Cả SEAL lẫn SBRAC (paper tiếp theo, đưa SEAL lên blockchain) đều không đề cập, và chỉ thêm deadline thì không giải quyết được. Chúng tôi đề xuất chứng minh thua π_lose và chứng minh rằng nó vá được lỗ hổng này.
2. **Cách xử lý bidder không phản hồi chưa được đặc tả.** SEAL chỉ nhắc tiền cọc như một động lực không chính thức và không có mốc thời gian nào. SBRAC tịch thu tiền cọc khi dữ liệu gian lận, nhưng không có mốc thời gian thì một bidder chỉ đơn giản ngừng phản hồi sẽ không bao giờ bị phát hiện. Chúng tôi thêm deadline cho mọi giai đoạn và chứng minh rằng mọi trường hợp bị treo đều quy được cho bidder gian lận, không bao giờ cho bidder trung thực. Bản thân deadline là kỹ thuật chuẩn của smart contract; đóng góp là kết quả quy trách nhiệm được chứng minh hình thức.

Cả hai hiện đã được hiện thực trong hợp đồng thông minh và client (mục 5).

**Tổng số trên mô hình cuối cùng:** 42 lemma ở mô hình chính và 55 lemma ở biến thể accountability, tất cả đều verified (khoảng 13 và 23 phút, chạy song song hai lemma). Mỗi lần chạy privacy mất từ 3 đến 75 giây. Mô hình đấu giá xuôi chứng minh cùng các lemma đó với cùng số bước.

---

## 2. Phạm vi và cách tiếp cận

### 2.1 Mô hình hóa giao thức, không mô hình hóa hợp đồng

SEAL giả định một bulletin board công khai, có xác thực và chỉ cho ghi thêm. Mô hình chỉ chứa lớp này:

- Bidder đăng thông điệp lên một kênh công khai, gắn với danh tính của mình.
- Một rule **public verifier** kiểm tra mỗi proof với dữ liệu đã có trên board, tính các bit kết quả `T_j`, vị trí quyết định trước đó `←j` và giá, rồi ghi kết quả thành action fact.
- Adversary thấy mọi thông điệp và điều khiển thứ tự thông điệp.

Mô hình bỏ qua tiền cọc, thanh toán, gas, cách lưu trữ, revert, thứ tự giao dịch và quy tắc hòa "claim hợp lệ đầu tiên thắng". Verifier đơn giản bỏ qua các thông điệp không hợp lệ, và lemma về người thắng áp dụng cho mọi người claim hợp lệ. Mối liên hệ giữa mô hình và hợp đồng được kiểm tra bằng test tích hợp Hardhat.

### 2.2 Kích thước

| Tham số | Giá trị | Ghi chú |
|---|---|---|
| Số bidder `n` | 4 | `B1`, `B2` trung thực; `B3`, `B4` gian lận: mọi khóa, bit và thông điệp của họ do adversary chọn. Đây là mức thông đồng tối đa `n − 2` mà SEAL cho phép. |
| Độ dài giá thầu `c` | 3 | Giá thầu 3 bit. Với hai bidder gian lận, các lemma về phép tổng không kết thúc ở `c = 4` (`c = 4` vẫn chạy được với mô hình chỉ có bidder trung thực). |

### 2.3 Ba biến thể trong một file

| Biến thể | Cờ | Nội dung |
|---|---|---|
| Chính | không | correctness, người thắng, completeness, fairness, bí mật của khóa (trace property) |
| Accountability | `-D=ACCOUNT` | mô hình chính cộng deadline, blame và π_lose; mọi lemma của mô hình chính được chứng minh lại trong biến thể này |
| Privacy | `--diff -D=PRIVACY` | mô hình rút gọn cho observational equivalence; các biến thể phụ `-D=ONE_HONEST`, `-D=NO_CANCEL` |

### 2.4 Các phép trừu tượng

Lý thuyết Diffie-Hellman của Tamarin không có phép cộng điểm có triệt tiêu, nên phép tổng AV-net `Σ_i b_ij` không mô hình trực tiếp được. Đại số AV-net (`Σ_i x_ij·Y_ij = O`) được kiểm tra bằng test TypeScript.

| Đối tượng | Trong mô hình | Cách kiểm tra |
|---|---|---|
| Commitment `ε_ij` | `com(p, α)` | không có destructor, nên binding và hiding |
| Cryptogram `b_ij` | `cg(d, x, r)` | term mờ (opaque); `cg(0, …)` đại diện cho `x·R`, `cg(1, …)` cho `x·Y` |
| `d = p ∨ s` của bidder trung thực | `or2(p, s)` (hàm private) | phương trình `or2(0, y) = y`, `or2(1, y) = 1` |
| Proof đăng ký π_key, π_0, π_bit | proof term `zkKey(V, …)`, `zkCom(V, j, …)` | verifier pattern-match các term này; adversary phải biết witness; `V` và `j` nằm trong term để mô hình hóa việc ràng buộc ngữ cảnh Fiat-Shamir |
| Proof mỗi vòng π_ij | proof lý tưởng | verifier tự dựng statement từ dữ liệu của mình và chấp nhận khi và chỉ khi statement đúng |
| Phép tổng ở vị trí `j` | multiset các bit đã được chấp nhận | `T_j = 1` khi và chỉ khi mọi bit đều bằng 1 (`T_j = AND_i d_ij`) |
| Reveal của người thắng | `chk(b, r)` | `chk(cg(0, x, r), r) = ok`, kiểm tra với `b_ij*` của chính người claim |
| Chứng minh thua π_lose | proof lý tưởng | chấp nhận khi và chỉ khi `b_ij*` của chính bidder là 1-cryptogram |

**Khả năng đại số của colluder.** Term mờ `cg` che mất một khả năng có thật. Ai biết `x_kj` của mọi bidder trừ `V_i` thì tính được cryptogram triệt tiêu `x_ij·Y_ij` (1-cryptogram) của `V_i` và so sánh với `b_ij` đã đăng. Mô hình privacy thêm khả năng này một cách tường minh bằng một rule (`AVnetCancel`).

### 2.5 Từ đấu giá xuôi sang đấu giá ngược

Trong đấu giá ngược, bidder còn trong cuộc đua có bit 0 nộp `x·R`, không triệt tiêu; mọi bidder khác nộp `x·Y`. Tổng AV-net bằng `O` khi và chỉ khi mọi bidder đều nộp `x·Y`. Gọi `x·R` là 0-cryptogram (như SBRAC) thì phép tổng trở thành `T_j = AND_i d_ij`, chính là bit thứ `j` của giá thấp nhất:

- `d_ij = p_ij ∨ d_i(←j)` với `d_i0 = 0`;
- vị trí `j` là vị trí quyết định khi và chỉ khi `T_j = 0`;
- người thắng giữ `x·R` tại vị trí quyết định cuối cùng `j*`, người thua giữ `x·Y`.

Công thức các proof vẫn là của SEAL. Chỉ có bit mà phép kiểm tra commitment mong đợi ở hai nhánh của π_ij là đổi chỗ cho nhau.

Trong mô hình symbolic, hai bit chỉ là hai hằng số khác nhau. Hoán đổi `bit0` và `bit1` trên toàn bộ mô hình đấu giá xuôi (rule, phương trình, restriction và phát biểu lemma) cho ra đúng mô hình đấu giá ngược. Ví dụ, "không giá thầu đã commit nào lớn hơn giá" trở thành "không giá thầu đã commit nào nhỏ hơn giá". Phép hoán đổi giữ nguyên cấu trúc của mọi chứng minh. Điều này đã được xác nhận: mọi lemma được chứng minh lại trên mô hình đấu giá ngược với đúng số bước như trên mô hình đấu giá xuôi.

---

## 3. Kết quả

Thời gian là thời gian thực của từng lần chạy, với hai lần chạy song song (mỗi lần 2 nhân, 4 GB), đã gồm khoảng 25 s precomputation mỗi lần chạy.

### 3.1 Correctness, người thắng và completeness

| Tính chất | Lemma | Kết quả |
|---|---|---|
| Không giá thầu đã commit nào (trung thực hay gian lận) nhỏ hơn giá | `lower_1`, `lower_2`, `lower_3` | verified (129 / 238 / 518 bước, 32–43 s) |
| Giá là một giá thầu đã commit | `price_attained` | verified (86 bước, 29 s) |
| Người claim hợp lệ giữ giá thấp nhất | `winner_is_min` | verified (342 bước, 42 s) |
| Mọi thông điệp của bidder trung thực được chấp nhận | `honest_accepted` | verified (358 bước, 37 s) |
| Một lần chạy đầy đủ với hai bidder gian lận đạt được giá và người thắng (giá thầu `001`, `100`, `010`, `110`, giá `001`) | `executable` | verified (157 bước, 177 s) |
| Cryptogram của bidder gian lận có thể được chấp nhận | `exec_dishonest_accepted` | verified (35 bước, 30 s) |

**Cấu trúc chứng minh.** Tamarin không làm được quy nạp theo vị trí bit. Vì vậy lập luận correctness của SEAL được tách thành một chuỗi lemma phụ tái sử dụng được, mỗi lemma ứng với một bước chứng minh:

| Lemma phụ | Nội dung | Bước tương ứng trong lập luận của SEAL |
|---|---|---|
| `check_in_race`, `check_out` | khi còn trong cuộc đua thì `d = p`; sau khi thua thì chỉ chấp nhận `d = 1` | soundness của π_ij |
| `round_bit`, `round_bidbit` | bit dùng ở vòng `j` là bit đã commit | liên kết giữa `b_ij` và `ε_ij` |
| `status_*` | `d_i0 = 0`; trạng thái cuộc đua được cập nhật tại các vị trí quyết định | `d_ij = p_ij ∨ d_i(←j)` |
| `tally_*`, `step_*` | `T_j = AND_i d_ij`, chỉ được tính sau khi cả 4 bidder đã đăng | tính đúng của AV-net (trừu tượng) |
| `in_race_k`, `race_k` | bidder còn trong cuộc đua ở vòng `k` khi và chỉ khi tiền tố giá thầu của nó bằng `T_1 … T_{k−1}` | bất biến cốt lõi |
| `alive_k`, `winner_zero` | luôn còn ít nhất một bidder trong cuộc đua | giá đạt được bởi một giá thầu thật |
| `lower_k`, `price_attained` | giá là giá thấp nhất | định lý correctness |

### 3.2 Privacy của giá thua

Mô hình đầy đủ không kết thúc ở chế độ diff. Vì vậy privacy được chứng minh trên một mô hình rút gọn, tái sử dụng các kết quả về verifier ở mục 3.1:

- Bidder trung thực đăng commitment và cryptogram đúng như giao thức, với giá thầu là một term `diff`.
- Colluder có thể đóng góp bit tùy ý vào phép tổng ở mọi vị trí. Adversary này **mạnh hơn** adversary thật, nên kết quả vẫn đúng với adversary thật.
- **Thiết lập:** bidder trung thực `H1` bid `diff(101, 010)` và `H2` bid `diff(010, 101)`, tức là hoán đổi hai giá thua (công thức hoán đổi chuẩn của vote privacy, Delaune, Kremer và Ryan). Một colluder giữ giá thấp nhất, nên giá và người thắng giống nhau ở cả hai bên.

| Lần chạy | Kết quả | Thời gian |
|---|---|---|
| 2 bidder trung thực, hoán đổi giá thầu | **verified** (13 149 bước) | 75 s |
| 1 bidder trung thực (`-D=ONE_HONEST`, 3 colluder) | **tìm ra tấn công** (8 bước, qua `AVnetCancel`) | 5 s |
| 1 bidder trung thực, bỏ rule triệt tiêu (đối chứng) | verified (11 761 bước) | 51 s |
| Sanity: tồn tại lần chạy đầy đủ ở cả hai bên (`priv_executable`) | verified | 3–4 s |

Các lần chạy này dùng 4 nhân và 8 GB mỗi lần.

**Ý nghĩa:**

- Với 2 bidder trung thực, colluder không biết ai giữ giá thua nào, cũng không biết mỗi bidder trung thực rời cuộc đua ở đâu.
- Với 1 bidder trung thực, colluder dựng lại 1-cryptogram `x·Y` của bidder đó và so với cryptogram đã đăng, nên biết trạng thái cuộc đua của nó ở mọi vòng.
- Lần chạy đối chứng cho thấy tấn công đến từ phép triệt tiêu AV-net, không phải từ phép trừu tượng.
- Với 2 bidder trung thực, rule triệt tiêu không bao giờ bắn được, vì adversary không có khóa của bidder trung thực còn lại. Vậy kết quả tích cực không phải do bỏ rule này đi.

### 3.3 Accountability (`-D=ACCOUNT`)

Mô hình chính cộng thêm deadline, blame và π_lose:

- Sau deadline của một vòng, một rule timeout ghi `Stuck(j)` và `Blame(V, j)`.
- **Hành vi của hợp đồng, dưới dạng restriction:** không nhận submission nào sau deadline (`LateRound`), và chỉ blame những bidder không có submission được chấp nhận (`RoundBlame`).
- **Giả định `honest_responsive`:** bidder trung thực nộp trước deadline.
- **Giai đoạn reveal:** mỗi bidder hoặc reveal `r_ij*`, hoặc gửi π_lose. Nếu đến deadline vẫn chưa có người thắng, mọi bidder không làm việc nào trong hai việc đó đều bị blame.

| Tính chất | Lemma | Kết quả |
|---|---|---|
| Một vòng có thể bị kẹt; bidder trung thực được chấp nhận và kẻ gây kẹt bị blame | `exec_round_stall` | verified (27 bước, 66 s) |
| Người thắng gian lận im lặng bị blame; người thua tự minh oan bằng π_lose | `exec_reveal_stall` | verified (151 bước, 518 s) |
| Bidder trung thực không bao giờ bị blame | `honest_never_blamed` | verified (78 bước, 34 s) |
| Vòng bị kẹt luôn blame một bidder gian lận không có submission | `round_stall_attributable` | verified (13 bước, 37 s) |
| Vòng bị blame thật sự không thể hoàn thành | `stuck_is_real` | verified (10 736 bước, 204 s) |
| Người thắng không thể giả vờ thua | `lose_sound` | verified (2 bước, 34 s) |
| Không phải mọi bidder đều chứng minh được là thua | `not_all_lost` | verified (22 bước, 33 s) |
| Reveal bị kẹt luôn blame một bidder gian lận | `reveal_stall_attributable` | verified (26 bước, 33 s) |
| Khi reveal bị kẹt, luôn có một bidder gian lận giữ giá thấp nhất mà không reveal và không chứng minh thua | `reveal_stall_min_holder` | verified (32 bước, 32 s) |
| Bidder trung thực giữ giá thấp nhất luôn thắng trước deadline reveal | `honest_min_wins` | verified (4 bước, 32 s) |

Liveness ("cuộc đấu giá luôn kết thúc") không phải là trace property. Mô hình chứng minh các trace property gần nhất: mọi đình trệ đều quy được cho bidder gian lận, và trạng thái kết thúc có thể đạt được.

### 3.4 Fairness và bí mật

Các tính chất này được bổ sung sau khi rà soát lại theo chương *Property Specification* và *Accountability* trong manual của Tamarin.

**Fairness.** Giống như hợp đồng, nơi `addBidder` commit mọi bit trong một giao dịch và vòng 1 chỉ mở sau khi đăng ký xong, verifier chỉ chấp nhận thông điệp của một vòng sau khi bidder đã commit toàn bộ giá thầu. Các lemma cho thấy không giá thầu nào thay đổi được một khi kết quả bắt đầu được công khai:

| Tính chất | Lemma | Kết quả |
|---|---|---|
| Thông điệp của một vòng chỉ được chấp nhận sau khi toàn bộ giá thầu đã được commit | `committed_check` | verified (50 bước, 31 s) |
| Mọi bit đều được commit trước thời điểm đó | `committed_bits` | verified (410 bước, 39 s) |
| Mọi bit của mọi giá thầu đều được commit trước khi `T_1` công khai | `bids_fixed` | verified (26 bước, 30 s) |

**Bí mật của khóa** (theo mẫu secrecy của manual):

| Tính chất | Lemma | Kết quả |
|---|---|---|
| Adversary không bao giờ biết `x_ij` hay `α_ij` của bidder trung thực | `honest_secret_keys` | verified (53 bước, 41 s) |
| Adversary chỉ biết `r_ij` sau khi chủ của nó reveal | `honest_secret_r` | verified (61 bước, 39 s) |

Bản thân các bit giá thầu không phát biểu được dưới dạng secrecy, vì `0` và `1` là hằng công khai. Vì vậy privacy của giá thầu phải dùng observational equivalence (mục 3.2).

### 3.5 Chưa chứng minh được

- **`winner_authentic`**, tức non-injective agreement theo phân cấp của Lowe: một bidder trung thực chỉ được công bố là người thắng sau khi chính nó đã reveal. Chứng minh timeout ở 600 s (trên mô hình đấu giá xuôi), và việc tách thành các lemma phụ cũng không giúp được.
  - **Lập luận bằng tay:** một claim hợp lệ cần `r` thỏa `chk(b, r) = ok`, với `b` là cryptogram của chính người claim. Theo `honest_secret_r`, adversary chỉ biết `r` của bidder trung thực sau khi bidder đó đã reveal nó.
- **Các mẫu của manual không áp dụng:**
  - injective agreement: chỉ có một phiên đấu giá;
  - perfect forward secrecy: không có khóa dài hạn;
  - aliveness và weak agreement: yếu hơn tính chất đã lập luận ở trên.

---

## 4. Phát hiện về giao thức

1. **Exclusive privacy cần ít nhất 2 bidder trung thực,** đúng như SEAL nói. Tamarin chứng minh privacy với `n − 2` colluder và tìm ra tấn công với `n − 1` colluder.
2. **Giai đoạn reveal của SEAL không quy được trách nhiệm cho người thắng im lặng.** Privacy che giấu danh tính người thắng, nên một người thắng không bao giờ reveal sẽ không phân biệt được với những người thua.
   - **Đề xuất sửa, π_lose:** một chứng minh Chaum-Pedersen rằng cryptogram của bidder tại vị trí quyết định cuối cùng `j*` là `x·Y`, tức `X_ij* = x·G ∧ b_ij* = x·Y_ij*`. Trong đấu giá ngược, đây là 1-cryptogram. Người thắng giữ `x·R` và không thể tạo chứng minh này nếu không biết logarit rời rạc của `Y_ij*`.
   - **Vì sao nó hiệu quả:** mọi người thua đều tự minh oan được; `not_all_lost` cho thấy có ít nhất một bidder không làm được; `reveal_stall_min_holder` cho thấy bidder đó giữ giá thấp nhất.
   - **Cái giá về privacy:** π_lose chỉ tiết lộ "tôi không thắng".
   - **Tính mới:** cả SEAL lẫn SBRAC đều không bàn đến trường hợp người thắng im lặng. SEAL chỉ nói người thắng "can come forward" để chứng minh mình thắng. Thêm deadline là chưa đủ: sau khi hết hạn vẫn không biết phải phạt ai.
3. **Cách xử lý bidder không phản hồi chưa được đặc tả.**
   - SEAL chỉ nhắc tiền cọc như một động lực ("in practice, bidders often pay a deposit and get it refunded after showing that they have honestly followed the auction rules") và không đặc tả deadline hay timeout nào.
   - SBRAC tịch thu tiền cọc của bidder "submits data fraudulently" và chia cho những người tham gia khác, nhưng cũng không có mốc thời gian. Vì vậy một bidder ngừng phản hồi sẽ không bao giờ bị phát hiện, và cuộc đấu giá cùng mọi khoản tiền cọc bị đóng băng.
   - Chúng tôi thêm deadline cho mọi giai đoạn. Deadline là kỹ thuật chuẩn của smart contract. Đóng góp là kết quả hình thức: với các deadline này (và π_lose), mọi trường hợp bị treo đều quy được cho một bidder gian lận, và bidder trung thực không bao giờ bị phạt (mục 3.3).

Các phát hiện không phụ thuộc vào chiều của cuộc đấu giá: mô hình đấu giá xuôi chứng minh chúng bằng cùng các lemma.

---

## 5. Hệ quả cho phần hiện thực

Phát hiện 2 và 3 đã được hiện thực trong hợp đồng thông minh (`contracts/Auction.sol`), client (`utils/bidder.ts`, `utils/nizk.ts`) và test. Hợp đồng và client hiện thực đấu giá ngược. 82 test đều pass, gồm các test so với `min(bids)` và các test trong đó bidder nộp sai cryptogram hoặc giả mạo proof đăng ký.

| Mở rộng | Hiện thực |
|---|---|
| E1: deadline và timeout cho mỗi vòng | deadline đăng ký và một deadline cho mỗi vòng, đặt khi vòng mở; `timeoutRegistration()` hoàn tiền cho tất cả; `timeoutRound()` phạt các bidder không nộp |
| E2: π_lose | `proveLoss(proof)`, kiểm chứng trên chain bằng verifier NIZK tổng quát |
| E3: timeout cho giai đoạn reveal | `timeoutReveal()` phạt mọi bidder không reveal và cũng không chứng minh thua |
| Ngoài mô hình | purchaser trả giá thắng trong `settle` trước deadline settle; nếu không, `timeoutSettle()` phạt tiền cọc của purchaser. Mỗi bên tự rút tiền (`withdraw`), để một địa chỉ từ chối nhận ETH không chặn được timeout. Tiền cọc bị phạt được chia cho các bidder không bị phạt (giống SBRAC). |

**Reveal hai giai đoạn.** Người thắng được reveal cho đến deadline reveal. Chỉ khi không ai reveal thì một khung thời gian cho π_lose mới mở ra. Vì vậy trong trường hợp bình thường, người thua không bao giờ phải trả gas cho chứng minh thua.

**Khớp với mô hình.** Hợp đồng hiện thực trực tiếp các restriction của mô hình:

| Restriction | Hợp đồng |
|---|---|
| `LateRound` | `submitCryptogram` từ chối lời gọi sau deadline của vòng |
| `RoundBlame` | `timeoutRound` phạt đúng những bidder không có submission cho vòng hiện tại |
| `LateReveal` | `declareWinner` từ chối lời gọi sau deadline reveal |
| `LateLose` | `proveLoss` từ chối lời gọi sau deadline của π_lose |
| `RevealStuckNoWinner` | `timeoutReveal` yêu cầu chưa có người thắng nào được công bố |
| `RevealBlame` | `timeoutReveal` phạt đúng những bidder không có chứng minh thua |

Hợp đồng tách deadline reveal duy nhất của mô hình thành hai deadline, và chỉ cấm thêm hành vi chứ không cho phép thêm. Vì vậy mọi lần chạy của hợp đồng đều là một lần chạy của mô hình, với deadline của mô hình đặt tại deadline của π_lose, và các lemma accountability vẫn áp dụng.

**Độ dài deadline.** Mô hình chỉ giả định bidder trung thực hành động kịp thời (`honest_responsive`), và độ dài deadline là thứ làm giả định này trở nên thực tế. Test dùng 15 phút cho mọi giai đoạn. Khi triển khai thật, mỗi giai đoạn cần một độ dài khác nhau: giai đoạn đăng ký cần con người, còn các vòng chỉ cần một client luôn online. Luận văn sẽ thảo luận điểm này như một giả định đồng bộ.

---

## 6. Giới hạn và giả định

**Mô hình tin vào:**

- DDH hiding là hoàn hảo, NIZK soundness và zero-knowledge là hoàn hảo (mô hình symbolic);
- hợp đồng hiện thực đúng bulletin board và verifier (kiểm tra bằng test Hardhat);
- kích thước cố định `n = 4`, `c = 3`;
- đại số AV-net `Σ_i x_ij·Y_ij = O` (kiểm tra bằng test TypeScript).

**Giới hạn của kết quả:**

- Trong mô hình, π_ij và π_lose là proof lý tưởng. Việc ràng buộc ngữ cảnh Fiat-Shamir và soundness của chúng được kiểm tra bằng unit test của phần hiện thực, không phải bằng Tamarin.
- Phép tổng trừu tượng hóa `Y_ij` và chỉ số của bidder.
- **Privacy:**
  - Được chứng minh trên một mô hình rút gọn, với một cặp giá thua hoán đổi (`101`, `010`) và một colluder giữ giá thấp nhất. Việc ghép với mô hình chính được lập luận, không được máy kiểm tra.
  - Là kết quả symbolic: phép triệt tiêu AV-net là khả năng đại số duy nhất của colluder được mô hình hóa, và chúng tôi không chứng minh được rằng không còn khả năng nào khác.
- **Accountability:** quy tắc blame của hợp đồng và tính phản hồi kịp thời của bidder trung thực là restriction, không phải tính chất đã được chứng minh.

**Các hướng mở rộng có thể làm (chưa làm):**

- **Privacy rộng hơn:** trường hợp người thắng là bidder trung thực, và các công thức không dùng hoán đổi để che giá trị giá thầu, không chỉ che việc giá thầu thuộc về ai. Hướng này có nguy cơ không kết thúc, như những lần thử đầu tiên.
- **Lemma accountability có sẵn của Tamarin:** dùng chúng sẽ chứng minh được blame là tối thiểu và duy nhất, thay vì phát biểu quy tắc blame dưới dạng restriction.

---

## 7. Phương pháp: làm cho các chứng minh kết thúc

Phần lớn công sức dành cho việc làm cho các chứng minh kết thúc, chứ không phải cho việc mô tả giao thức (khoảng 20 rule). Công việc này được làm trên mô hình đấu giá xuôi, và mô hình đấu giá ngược thừa hưởng toàn bộ qua phép hoán đổi bit. Mọi cách sửa đều thuộc một trong ba loại, và không loại nào thay đổi ngữ nghĩa của giao thức:

- một cách viết lại tương đương;
- thông tin dư thừa vốn đã đúng;
- điều khiển việc tìm kiếm (oracle, ẩn lemma, tắt precomputation), không ảnh hưởng đến soundness.

| Vấn đề | Cách sửa | Hiệu quả (mô hình đấu giá xuôi) |
|---|---|---|
| Phép tổng `n` bên phá vỡ finite variant property | phép tổng là multiset các bit được bọc | `upper_1` (nay là `lower_1`): từ timeout 400 s xuống 32 s |
| Các nút trạng thái trùng lặp | fact trạng thái mang id tươi; action chỉ xảy ra một lần | `executable`: từ timeout 400 s xuống 23 s |
| Restriction hoặc kết luận dạng tuyển gây phân nhánh sớm | rule riêng cho từng giá trị bit; tách lemma (`upper_k` / `lower_k`, `price_attained`) | |
| Không biết `T_j` là một bit | rule tổng riêng cho kết quả 0 và 1 | precomputation 65 s → 3 s |
| Thứ tự goal sai | oracle xếp hạng goal theo từng lemma | |
| Quá nhiều lemma tái sử dụng được nhìn thấy | mỗi lemma chỉ thấy 1–6 lemma mà chứng minh của nó cần | giải quyết phần lớn các timeout còn lại |
| Proof mỗi vòng dạng proof term: source saturation không kết thúc | proof lý tưởng do rule verifier kiểm tra | |
| Mô hình đầy đủ ở chế độ diff không kết thúc | mô hình privacy rút gọn với diff dạng hoán đổi | từ không có kết quả sau 10 phút xuống 74 s |
| Rule "commit trước các vòng" làm số nguồn precompute nhân lên | tắt precomputation trên các premise của nó | precomputation 206 s → 25 s |

**Bài học:**

1. Tìm nguyên nhân trước khi sửa mô hình: ghi log các goal đưa cho oracle, dùng chứng minh có giới hạn số bước, và đo thời gian các bản rút gọn của mô hình.
2. Ở chế độ diff, tránh phương trình trong các rule có output được kết hợp lại, và chọn diff là một hoán vị, để các giá trị tổng hợp bằng nhau ở cả hai bên.
3. Thay đổi nhỏ có ảnh hưởng lớn. Một premise dư thừa biến một timeout thành vài giây; một premise mới làm mọi lần chạy chậm thêm 3 phút.
4. Một biến thể giao thức chỉ là phép đổi tên của bản gốc có thể tái sử dụng toàn bộ công sức chứng minh. Ở đây đấu giá ngược là phép hoán đổi hai bit; xây dựng nó từ mô hình đấu giá xuôi mất khoảng một giờ chỉnh sửa và 40 phút chạy chứng minh.

---

## 8. Tái lập

- **Phần cứng:** Apple M1 (8 nhân, 16 GB).
- **Giới hạn tài nguyên:** mỗi lần chạy bị giới hạn ở 4 nhân và 8 GB, kèm một timeout cứng. Chạy không giới hạn đã làm treo máy.
- **Mỗi lần chạy một lemma:**

```sh
perl -e 'alarm shift; exec @ARGV' 300 nice -n 10 \
  tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 \
  [--heuristic=o --oraclename=tamarin/oracle.py] [-D=ACCOUNT] \
  --prove=<lemma> tamarin/auction.spthy
```

- **Mô hình đấu giá xuôi:** cùng các lệnh trên với `tamarin/seal_auction.spthy`.
- **Privacy:** `--diff -D=PRIVACY [-D=ONE_HONEST [-D=NO_CANCEL]] --prove=Observational_equivalence`, với heuristic mặc định. Mỗi lần chạy dưới 2 phút.
- **Heuristic:** phần lớn lemma của mô hình chính dùng oracle. `executable`, `exec_dishonest_accepted`, `tally_all` và phần lớn lemma accountability dùng heuristic mặc định.
