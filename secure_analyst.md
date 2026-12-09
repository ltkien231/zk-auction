# Tamarin có phù hợp để phân tích SEAL không?

Phân tích ưu và nhược điểm khi dùng Tamarin Prover để kiểm chứng giao thức đấu giá kín SEAL (bản triển khai trong repo này: forward auction, chỉ dùng Stage 2, có vị trí ảo `j = 0`). Ở mỗi điểm, tài liệu chỉ ra **đặc điểm nào của SEAL** hoặc **đặc điểm nào của Tamarin** gây ra điểm mạnh hay điểm yếu đó.

Dẫn chứng cụ thể lấy từ `tamarin/auction.spthy` và kinh nghiệm thực tế ở bước T1–T2.

---

## 1. Kết luận ngắn

Tamarin là công cụ **hợp lý nhưng không đủ** cho SEAL.

- **Hợp lý** cho *lớp logic giao thức*: luồng thông điệp trên bulletin board, ràng buộc giữa commitment, cryptogram và proof, việc verifier tự tính `←j` và `Y_ij`, chống replay, quy tắc chọn người thắng, truy trách nhiệm (accountability). Đây đúng là lớp mà lỗi của SBRAC nằm ở đó (bit AV-net không gắn với commitment), và là loại lỗi Tamarin tìm rất giỏi.
- **Không đủ** cho *lõi mật mã*: phép cộng điểm có triệt tiêu của AV-net (`Σ x_ij·Y_ij = O`), giả thiết DDH, tính sound và zero-knowledge của NIZK, Fiat-Shamir, và định nghĩa exclusive-privacy mang tính tính toán (computational). Ở lớp này Tamarin chỉ làm việc được với một **mô hình trừu tượng do người viết tự đặt ra**, nên kết quả chỉ mạnh bằng độ đúng của sự trừu tượng đó.

Vì vậy Tamarin nên được dùng như **một trong ba trụ** của luận văn, cùng với chứng minh rút gọn (reduction) của bài báo SEAL cho lõi mật mã, và test TypeScript/Hardhat cho đại số AV-net và hợp đồng. Không nên trình bày nó như một bằng chứng bảo mật đầy đủ.

---

## 2. Bối cảnh: hai công cụ có bản chất khác nhau

| | SEAL | Tamarin |
|---|---|---|
| Bản chất | Giao thức tính toán đa bên (MPC) chuyên dụng: tính `max` của các giá thầu mà không cần bên tin cậy | Công cụ kiểm chứng **symbolic** (mô hình Dolev-Yao) cho giao thức mật mã |
| Bảo mật dựa trên | Đại số nhóm (cộng điểm trên BLS12-381 G1), DDH, NIZK có soundness | Thông điệp là **term**, mật mã là **hoàn hảo**, kẻ tấn công chỉ dùng các phép toán được khai báo |
| Tham số | `n` bidder và `c` bit tùy ý | Số phiên không giới hạn, nhưng cấu trúc tham số hóa (mảng độ dài `c`, tổng trên `n` bên) khó biểu diễn |
| Tính chất cần chứng minh | Correctness, exclusive-privacy (gần với indistinguishability), accountability, fairness | Trace property (logic bậc nhất trên vết) và observational equivalence (chế độ `diff`) |

Độ lệch giữa hai cột này chính là nguồn gốc của hầu hết ưu và nhược điểm dưới đây.

---

## 3. Ưu điểm

### 3.1 SEAL có cấu trúc "bulletin board + public verifier", đúng kiểu Tamarin mô hình tốt

**Đặc điểm của SEAL:** không có auctioneer. Mọi thứ được đăng công khai, ai cũng kiểm tra được. Bảo mật **không** dựa trên kênh bí mật mà dựa trên việc mỗi thông điệp công khai được kèm proof.

**Đặc điểm của Tamarin:** mặc định kẻ tấn công điều khiển toàn bộ mạng (đọc, chặn, sắp xếp lại, chèn thông điệp). Đây vốn là điểm khó với giao thức cần kênh bảo mật, nhưng với SEAL nó lại khớp tự nhiên: bulletin board = kênh `Out`/`In` công khai, verifier = một rule công khai.

**Hệ quả:** mô hình đơn giản và trung thực. Trong `auction.spthy`, các rule `TallyAdd`, `TallyDone0/1`, `Price` là verifier; bidder chỉ `Out(...)`. Kẻ tấn công thấy mọi thứ và chọn thứ tự, đúng như trên blockchain thật, nơi miner/MEV quyết định thứ tự giao dịch.

### 3.2 Kẻ tấn công nội bộ (bidder thông đồng) được mô hình miễn phí

**Đặc điểm của SEAL:** mối đe dọa chính không phải kẻ ngoài, mà là **bidder gian lận và thông đồng** (tối đa `n − 2`). Họ biết khóa của mình, có thể chọn bit tùy ý, gửi cryptogram sai, hoặc bỏ cuộc.

**Đặc điểm của Tamarin:** một bên gian lận chỉ đơn giản là một bên mà kẻ tấn công nắm toàn bộ bí mật: thông điệp của `D1`, `D2` đến từ `In`. Kẻ tấn công sẽ tự động thử **mọi** chiến lược, kể cả những chiến lược con người không nghĩ ra (gửi lại cryptogram của người khác, gửi cryptogram của vị trí khác, phối hợp giữa hai colluder).

**Hệ quả:** lemma như `sound_price` ("price vẫn là max dù `D1`, `D2` gian lận") được kiểm tra trên tất cả hành vi của colluder, không chỉ trên vài kịch bản test.

### 3.3 Lỗi kiểu SBRAC là lỗi symbolic, và Tamarin tìm loại lỗi này rất tốt

**Đặc điểm của SEAL:** điểm khác biệt quan trọng nhất của SEAL so với SBRAC không nằm ở toán, mà ở **cấu trúc ràng buộc**: mỗi cryptogram `b_ij` phải được chứng minh nhất quán với `ε_ij` và với `b_i←j`. Đây là một tính chất "ai liên kết với cái gì", hoàn toàn mang tính logic.

**Đặc điểm của Tamarin:** rất mạnh ở việc tìm lỗi thiếu ràng buộc: thông điệp không được gắn với ngữ cảnh, giá trị lấy từ input thay vì tự tính, proof dùng lại được ở chỗ khác.

**Ví dụ cụ thể có thể kiểm chứng trong mô hình:**

| Thay đổi trong mô hình (mutation) | Lỗi tương ứng ngoài đời | Lemma kỳ vọng thất bại |
|---|---|---|
| Bỏ `ε_ij` khỏi statement của `verRound` | Lỗi của SBRAC: bit gửi đi không gắn với bit đã commit | `sound_price`, `winner_is_max` |
| Verifier lấy `←j` từ thông điệp của bidder | Bidder tự chọn "vị trí quyết định trước đó" | `sound_price` |
| Bỏ `V`, `j` khỏi proof term | Thiếu ngữ cảnh Fiat-Shamir → replay proof sang bidder / vị trí khác | `sound_price`, `winner_is_max` |
| `chk` không gắn với cryptogram của chính người gọi | Sao chép `r_wj*` từ mempool để nhận thắng | `winner_is_max` |

Chạy các mutation này và cho thấy Tamarin tìm ra tấn công là một kết quả có giá trị cho luận văn: nó chứng minh rằng mỗi thành phần ràng buộc trong thiết kế đều *cần thiết*, chứ không chỉ *đủ*.

### 3.4 Tamarin hỗ trợ observational equivalence, đúng dạng của tính riêng tư

**Đặc điểm của SEAL:** exclusive-privacy là tính chất **không phân biệt được** (indistinguishability): colluder không phân biệt được hai thế giới có giá thầu thua khác nhau, miễn là kết quả công khai (giá thắng, max của các giá trung thực) giống nhau. Đây không phải trace property ("bí mật `x` không bao giờ bị lộ"), vì từng bit không phải là một bí mật độc lập; điều quan trọng là *tương quan* giữa các bit và thời điểm rời cuộc đua.

**Đặc điểm của Tamarin:** là một trong số ít công cụ tự động hỗ trợ equivalence với số phiên không giới hạn (chế độ `--diff`, cùng với ProVerif).

**Hệ quả:** biến thể `PRIVACY` (H1 bid `diff('0110', '1001')`) diễn đạt đúng câu hỏi: "colluder có biết H1 rời cuộc đua ở `j = 1` hay `j = 2` không?". Biến thể `ONE_HONEST` kỳ vọng tìm ra tấn công, qua đó kiểm tra rằng mô hình không "quá mạnh". Đây là một thiết kế thí nghiệm tốt, có kiểm soát âm (negative control).

### 3.5 Accountability diễn đạt được tự nhiên bằng trace property

**Đặc điểm của SEAL:** mục tiêu "gian lận bị nhận diện" là một tính chất về vết thực thi: nếu vòng `j` bị kẹt thì phải có một bidder bị `Blame`, và bidder đó không trung thực.

**Đặc điểm của Tamarin:** logic bậc nhất trên action facts với lượng từ trên thời điểm (`#i < #k`) diễn đạt chính xác những câu như vậy (`honest_never_blamed`, `round_stall_attributable`).

**Giá trị thêm:** quá trình mô hình hóa đã phát hiện một **lỗ hổng ở chính giao thức**: nếu người thắng không reveal, không ai biết ai là người thắng (vì privacy che đi điều đó), nên không thể blame. Từ đó đề xuất π_lose. Đây là một đóng góp thiết kế có được *nhờ* phải viết mô hình hình thức.

### 3.6 Phản ví dụ cụ thể và kiểm tra tự động

Khi lemma sai, Tamarin đưa ra một vết tấn công cụ thể (dãy rule, thông điệp). Điều này hữu ích hơn nhiều so với chứng minh viết tay, nơi lỗi thường bị bỏ sót. Mô hình cũng dễ kiểm tra lại khi giao thức thay đổi (ví dụ khi chuyển sang reverse auction, chỉ cần đảo `bit0`/`bit1` trong vài phương trình và chạy lại).

---

## 4. Nhược điểm

### 4.1 Lõi AV-net là đại số nhóm abel, Tamarin không biểu diễn được trực tiếp

**Đặc điểm của SEAL:** toàn bộ việc tính `T_j = OR_i d_ij` dựa trên một phương trình đại số: `Σ_i x_ij·Y_ij = O`, tức là phép cộng điểm có **phần tử nghịch và triệt tiêu** trên nhiều bên. Tính riêng tư cũng dựa trên đó: chỉ *tổng* của `n` cryptogram mới có nghĩa, từng cryptogram riêng lẻ trông ngẫu nhiên.

**Đặc điểm của Tamarin:**

- Builtin `diffie-hellman` mô hình phép nhân trong số mũ (nhóm abel nhân của các exponent), nhưng **không có phép cộng giữa các phần tử nhóm**, tức là không có `g^a · g^b` với triệt tiêu.
- Người dùng không được khai báo hàm AC (kết hợp, giao hoán) riêng; chỉ có các builtin (`multiset`, `xor`, `diffie-hellman`, `bilinear-pairing`).
- Phương trình người dùng phải là hệ viết lại hội tụ có *finite variant property*. Một nhóm abel tổng quát kết hợp với phép nhân vô hướng không thỏa điều kiện này (unification modulo theory như vậy không có thuật toán hữu hạn).

**Hệ quả trong mô hình:** phải thay AV-net bằng hàm `add` riêng tư, cộng **từng cryptogram một theo thứ tự cố định** (`add(bit0, cg(bit0,x,r)) = bit0`, ...). Đây là "OR có kiểm soát", không phải phép cộng điểm. Mọi tính chất phụ thuộc vào đại số AV-net (đúng đắn của tổng, triệt tiêu `x_ij·Y_ij`, vai trò của chỉ số bidder `i` trong `Y_ij`) đều **nằm ngoài** phạm vi chứng minh và phải được kiểm tra bằng test TypeScript.

Ghi chú trong mô hình đã cho thấy sự mong manh này: một `tally` 4 ngôi với 5 phương trình chồng nhau tạo ra quá nhiều variant khiến precomputation không bao giờ kết thúc; và nếu `add` để công khai thì kẻ tấn công tính được `add(bit0, b) = d` cho *một* cryptogram, tức là đọc được bit, điều AV-net thật không cho phép.

### 4.2 Khả năng của kẻ tấn công phải do người mô hình tự liệt kê

**Đặc điểm của SEAL:** colluder có những khả năng đại số thật: kết hợp tuyến tính các cryptogram, triệt tiêu một phần tổng, so sánh với giá trị tự tính. Khả năng điển hình là quan sát trong `AVnetCancel`: biết `x_kj` của mọi bên khác thì tính được 0-cryptogram của nạn nhân.

**Đặc điểm của Tamarin:** kẻ tấn công **chỉ** làm được những gì phương trình và rule cho phép. Khi `cg` là term mờ (opaque), mọi khả năng đại số phải được thêm bằng tay dưới dạng rule oracle.

**Hệ quả:** kết quả privacy chỉ đúng *tương đối* với danh sách khả năng đã liệt kê. Nếu có một tấn công đại số khác mà người mô hình không nghĩ tới (ví dụ dùng tổng công khai của vòng trước cùng với cryptogram của colluder để suy ra tổng một phần của các bên trung thực), Tamarin sẽ **không** tìm ra và vẫn báo "verified". Biến thể `ONE_HONEST` giúp kiểm tra một phần (oracle có thật sự kích hoạt được không), nhưng không chứng minh rằng danh sách oracle là **đầy đủ**. Đây là nhược điểm lớn nhất về mặt khoa học.

### 4.3 DDH, hiding và exclusive-privacy là tính chất tính toán; Tamarin là symbolic

**Đặc điểm của SEAL:**

- Commitment `ε_ij` chỉ hiding *tính toán* dưới DDH; binding là hoàn hảo.
- Exclusive-privacy trong bài báo được định nghĩa và chứng minh bằng reduction về DDH, với kẻ tấn công thời gian đa thức có xác suất thắng không đáng kể.

**Đặc điểm của Tamarin:** trong mô hình symbolic, `com(p, a)` không có destructor nên hiding là **hoàn hảo** và tuyệt đối. Không có khái niệm xác suất, độ dài khóa hay lợi thế (advantage).

**Hệ quả:**

- Tamarin không thể phát hiện lỗi như: tham số nhóm sai, tái sử dụng randomness `α_ij` giữa hai bit (trong symbolic thì `com(p1, a)` và `com(p2, a)` vẫn mờ, nhưng ngoài đời có thể lộ quan hệ), hay thiên lệch trong cách sinh số ngẫu nhiên.
- Không có định lý computational soundness tổng quát nào áp dụng cho lý thuyết phương trình tự đặt ra của mô hình này, nên kết quả symbolic không tự động chuyển thành kết quả tính toán.

### 4.4 NIZK được coi là hộp đen hoàn hảo

**Đặc điểm của SEAL:** gần như toàn bộ độ khó của SEAL nằm trong proof π_ij: CDS OR-composition 3 nhánh, mỗi nhánh là AND của các Chaum-Pedersen chia chung witness, Fiat-Shamir có ngữ cảnh. Lỗi thực tế ở loại hệ thống này thường nằm đúng ở đây:

- "Weak Fiat-Shamir" / "Frozen Heart": hash không bao gồm đủ statement (ví dụ thiếu `Y_ij` hay base point), cho phép giả mạo proof.
- Tổng challenge trong CDS kiểm tra sai, scalar không giảm mod `r`.
- Điểm không nằm trong subgroup, điểm vô cực được chấp nhận làm khóa.

**Đặc điểm của Tamarin:** proof được mô hình là `zkRound(st, w)` với phương trình `verRound(zkRound(st, w), st) = true`. Soundness và zero-knowledge được *giả định*, không được *chứng minh*. Cấu trúc bên trong (challenge, response, hash) không tồn tại trong mô hình.

**Hệ quả:** mọi lỗi kể trên đều **vô hình** với Tamarin. Mô hình chỉ khẳng định: "nếu NIZK đúng như đặc tả thì giao thức đúng". Việc NIZK *có* đúng như đặc tả hay không được kiểm tra bằng `test/nizk.test.ts` (các ca gian lận từng nhánh, replay, sửa đổi), không phải bằng Tamarin. Có thể mô hình chi tiết hơn (Schnorr với hash là hàm tự do), nhưng chi phí tăng rất mạnh và vẫn không bắt được lỗi số học.

### 4.5 SEAL có tham số `n` và `c`; Tamarin chỉ kiểm chứng một kích thước cố định

**Đặc điểm của SEAL:** giao thức được định nghĩa cho `n` và `c` bất kỳ, với tính toán lặp từng bit và trạng thái `←j` phụ thuộc vào toàn bộ lịch sử `T_1 … T_{j−1}`.

**Đặc điểm của Tamarin:** hỗ trợ không giới hạn số *phiên*, nhưng không có cách tự nhiên để nói "với mọi `c`" hay "tổng trên tất cả `n` bên". Danh sách và tổng phải được viết cụ thể.

**Hệ quả:**

- Mô hình cố định `n = 4`, `c = 4` (bid trong `[1, 15]`). Kết quả không tự động tổng quát cho `c = 16` hay `n = 100` như bản triển khai thật. Lập luận "lỗi nếu có sẽ xuất hiện ở kích thước nhỏ" (small-model) là hợp lý về trực giác nhưng chưa được chứng minh cho mô hình này.
- `Setup` phải liệt kê cứng `B1 … B4`, `'0' … '4'`, `!NextBidder`; lemma như `step_all`, `tally_all`, `in_race_2/3/4`, `upper_1 … upper_4` bị nhân bản theo từng vị trí.

### 4.6 So sánh số và "max" không có sẵn, dẫn đến bùng nổ trạng thái

**Đặc điểm của SEAL:** tính chất correctness là một tính chất số học: giá công bố là `max` theo thứ tự từ điển (MSB trước). Mỗi bit quyết định phụ thuộc vào tất cả bit trước, và mỗi bidder có trạng thái trong cuộc đua thay đổi theo từng vòng.

**Đặc điểm của Tamarin:** không có số nguyên hay thứ tự; tìm kiếm ngược (backward search) phân nhánh theo từng nguồn gốc có thể của mỗi fact.

**Hệ quả quan sát được ở T1–T2:**

- Lemma tổng quát "tồn tại một price" không kết thúc vì Tamarin phân nhánh trên cả 16 bit giá thầu; phải dùng giá thầu cụ thể 12, 6, 9, 3 cho `executable`.
- Restriction `p = bit0 | p = bit1` làm mọi chứng minh phân nhánh ngay từ đầu; phải tách thành `Commit0`/`Commit1`.
- Cần cả một chuỗi khoảng 40 lemma phụ với `[reuse]`, `[use_induction]`, một oracle tự viết (`tamarin/oracle.py`), và các mẹo như fact injective có `~id`, `OnlyOnce`, premise `!Slot(V)` dư thừa chỉ để hướng heuristic.
- Phải mất nhiều vòng sửa mô hình và oracle mới làm `upper_3`, `upper_4`, `price_attained` và các `alive_*` kết thúc (xem mục 8). Chi phí tăng chủ yếu theo `c` (n=2,c=2: 4 s; n=4,c=2: 90 s; n=2,c=4: hơn 120 s).

Đây không phải lỗi của người dùng mà là hệ quả trực tiếp của việc SEAL là một **phép tính** lặp theo bit, trong khi Tamarin được tối ưu cho giao thức **trao đổi khóa / xác thực** có ít vòng và ít trạng thái.

### 4.7 Diff-equivalence chặt hơn observational equivalence, và SEAL rẽ nhánh theo bit bí mật

**Đặc điểm của SEAL:** hành vi của bidder phụ thuộc vào bit bí mật: gửi 1-cryptogram hay 0-cryptogram, nhánh nào của π_ij là nhánh thật, thời điểm rời cuộc đua.

**Đặc điểm của Tamarin:** chế độ `--diff` kiểm tra *diff-equivalence*, một xấp xỉ chặt hơn observational equivalence: hai bên trái/phải phải đi qua **cùng một rule** ở mỗi bước. Nếu một rule chỉ áp dụng được ở một bên (vì pattern-match trên bit bí mật), Tamarin báo tấn công dù thật ra không có (false attack).

**Hệ quả:**

- Phải viết `d` bằng phương trình `and2(p, s)` thay vì hai rule riêng; rule trạng thái chỉ được match trên `T` công khai. Mô hình trở nên gián tiếp hơn và khó đọc hơn.
- Nếu Tamarin báo tấn công ở biến thể hai bidder trung thực, cần phân biệt tấn công thật với false attack của diff-equivalence bằng tay. Ngược lại, nếu chứng minh được thì kết quả là đúng (diff-equivalence kéo theo observational equivalence), nên rủi ro chỉ nằm ở chiều "không chứng minh được".
- Equivalence trên mô hình đầy đủ (4 bidder, 4 bit, có `AVnetCancel`) có nguy cơ không kết thúc cao hơn các trace lemma, vì phải khám phá cả hai hệ song song.

### 4.8 Liveness và các vấn đề thời gian không nằm trong phạm vi

**Đặc điểm của SEAL trên blockchain:** một rủi ro thực tế là đình trệ (bidder không gửi, người thắng không reveal). Khắc phục cần deadline và phạt deposit.

**Đặc điểm của Tamarin:** chỉ chứng minh trace property (safety). "Phiên đấu giá luôn kết thúc" là liveness, không biểu diễn trực tiếp được; thời gian thực, deadline và block height không có.

**Hệ quả:** mô hình chỉ chứng minh được dạng yếu hơn: mọi đình trệ đều quy được cho một bên gian lận (`round_stall_attributable`), cộng với khả năng kết thúc (`executable`). Việc hợp đồng thực sự phạt đúng người, đúng hạn vẫn cần kiểm chứng riêng.

### 4.9 Khoảng cách giữa mô hình và mã nguồn

**Đặc điểm của bản triển khai:** bảo mật thực tế còn phụ thuộc vào `Auction.sol`: `Y_ij = Q_ij − S_j`, `epsilonHash`, kiểm tra subgroup qua G1MSM, từ chối điểm vô cực, thứ tự giao dịch, front-running ở `declareWinner`, giới hạn gas.

**Đặc điểm của Tamarin:** mô hình được viết tay từ đặc tả, không sinh ra từ mã và không liên kết với mã. Hợp đồng được *giả định* cài đặt đúng bulletin board và verifier.

**Hệ quả:** một lỗi chỉ ở Solidity (ví dụ tính `Y_ij` sai chỉ số, quên kiểm tra `epsilonHash`, chấp nhận scalar `≥ r`) không thể bị Tamarin phát hiện. Liên kết này chỉ được đảm bảo bằng việc `nizk.ts` và `Auction.sol` có verifier giống hệt nhau và bằng test tích hợp.

### 4.10 Chi phí công sức và độ ổn định

Tamarin có thể không kết thúc, tiêu tốn rất nhiều RAM (đã nhiều lần làm treo máy, nên cần giới hạn `-N4 -M8G` và timeout), và rất nhạy với thay đổi nhỏ trong mô hình (thêm một premise dư thừa có thể giảm thời gian từ timeout xuống 60 s). Mỗi lần sửa rule phải chạy lại toàn bộ chuỗi lemma `[reuse]` để chuỗi chứng minh còn hợp lệ. Với thời gian có hạn của một luận văn, đây là chi phí đáng kể.

---

## 5. Bảng tổng hợp

| Khía cạnh của SEAL | Tamarin làm được? | Lý do (đặc điểm gây ra) | Nên kiểm chứng bằng gì |
|---|---|---|---|
| Luồng thông điệp, bulletin board, thứ tự tùy ý | Tốt | Dolev-Yao khớp với kênh công khai | Tamarin |
| Ràng buộc `b_ij` ↔ `ε_ij` ↔ `b_i←j` (lỗi SBRAC) | Tốt | Lỗi thiếu ràng buộc là lỗi symbolic | Tamarin + mutation |
| Ngữ cảnh proof, chống replay | Tốt (ở mức trừu tượng) | `V`, `j` nằm trong proof term | Tamarin + `nizk.test.ts` |
| Colluder chọn chiến lược tùy ý | Tốt | Kẻ tấn công tự động khám phá mọi hành vi | Tamarin |
| Người thắng đúng, tie, sao chép `r` | Tốt | Trace property | Tamarin |
| Accountability (blame) | Khá | Trace property, nhưng không có thời gian | Tamarin + test hợp đồng |
| Privacy losing bids | Có điều kiện | Có diff mode, nhưng phụ thuộc vào oracle đại số tự liệt kê và có thể false attack | Tamarin + chứng minh DDH của bài báo |
| Đại số AV-net `Σ x·Y = O` | Không | Không có nhóm abel cộng với triệt tiêu, không có AC tự định nghĩa | `protocol.test.ts`, chứng minh tay |
| DDH hiding, xác suất | Không | Mô hình symbolic, mật mã hoàn hảo | Reduction (bài báo SEAL) |
| Soundness/ZK của CDS, Fiat-Shamir | Không | NIZK là hộp đen | `nizk.test.ts`, chứng minh chuẩn của Schnorr/CDS |
| Tổng quát cho mọi `n`, `c` | Không | Mô hình cố định `n = 4`, `c = 4` | Lập luận tay / induction |
| Liveness, deadline | Không | Chỉ có safety | Thiết kế hợp đồng + test |
| Lỗi trong Solidity | Không | Mô hình không liên kết với mã | Test Hardhat, có thể thêm static analysis |

---

## 6. Có công cụ nào phù hợp hơn không?

Không có một công cụ nào bao phủ hết SEAL. Các lựa chọn khác chỉ dịch chuyển điểm mạnh/yếu:

- **ProVerif:** cùng mô hình symbolic, thường nhanh hơn Tamarin với equivalence, nhưng cũng không có nhóm abel cộng và có thể trả về "cannot be proved" do xấp xỉ. Có thể dùng làm phương án dự phòng cho phần privacy nếu `--diff` của Tamarin không kết thúc.
- **Maude-NPA:** hỗ trợ lý thuyết AC và một số lý thuyết đồng cấu tốt hơn, có thể biểu diễn gần hơn phép cộng của AV-net, nhưng hiệu năng và mức hỗ trợ equivalence hạn chế hơn.
- **DeepSec / Akiss:** equivalence cho số phiên có giới hạn; phù hợp vì SEAL vốn chỉ có một phiên đấu giá, nhưng lý thuyết phương trình hỗ trợ cũng giới hạn.
- **CryptoVerif / EasyCrypt:** mô hình computational, chứng minh được trực tiếp reduction về DDH và soundness của NIZK, tức là đúng phần Tamarin bỏ trống. Đổi lại, công sức rất lớn (EasyCrypt gần như chứng minh tay có máy kiểm tra).

Sự kết hợp hợp lý với phạm vi một luận văn: **Tamarin cho lớp logic + chứng minh của bài báo SEAL cho lớp mật mã + test cho đại số và hợp đồng**.

---

## 7. Khuyến nghị cho luận văn

1. **Nêu rõ phạm vi.** Viết rõ: "Tamarin kiểm chứng rằng, *với giả thiết các primitive là hoàn hảo và AV-net được trừu tượng như trên*, giao thức đảm bảo correctness, soundness trước `n − 2` colluder và accountability, cho `n = 4`, `c = 4`." Không viết "SEAL được chứng minh an toàn bằng Tamarin".
2. **Dùng mutation để thể hiện giá trị.** Mỗi thành phần ràng buộc (ε trong π_ij, `←j` do verifier tính, ngữ cảnh `V`/`j`, `chk` trên cryptogram của người gọi) nên có một biến thể bị bỏ đi và một tấn công Tamarin tìm ra. Đây là bằng chứng mạnh nhất rằng mô hình có khả năng phân biệt.
3. **Biện minh cho sự trừu tượng AV-net.** Liệt kê các khả năng đại số của colluder đã mô hình (`AVnetCancel`) và lý do tin rằng không còn khả năng nào khác quan trọng, hoặc thừa nhận đây là giới hạn. Kết quả `ONE_HONEST` tìm ra tấn công là kiểm soát âm bắt buộc phải có trước khi tin kết quả hai-bidder-trung-thực.
4. **Liên kết ba trụ.** Với mỗi giả thiết của mô hình Tamarin, chỉ ra nơi nó được kiểm tra: đại số AV-net → `protocol.test.ts`; NIZK → `nizk.test.ts` + chứng minh chuẩn; hợp đồng → `test/Auction.ts`; DDH → bài báo SEAL.
5. **Chuẩn bị phương án lùi.** Nếu `upper_3/4`, `price_attained` hoặc equivalence không kết thúc: giảm `c = 3`, rồi `n = 3`, theo thứ tự đã ghi trong `instructions.MD`, và ghi lại kết quả kèm giới hạn này.
