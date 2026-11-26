# Phân tích bảo mật SBRAC theo mô hình STRIDE

Tài liệu này phân tích protocol SBRAC (Chen et al., JISA 2022) theo mô hình STRIDE. Có hai cấp độ:

- **Protocol (paper):** thiết kế gốc, có NIZK proof và cơ chế phạt bằng deposit.
- **Implementation (repo này):** [contracts/Auction.sol](contracts/Auction.sol) trên BLS12-381 (EIP-2537). Bản này chưa kiểm tra ZK proof on-chain và chưa có kiểm soát vòng (round gating).

Mỗi mối đe dọa được ghi mức độ: **Critical / High / Medium / Low**. Cột "Paper" và "Impl" cho biết mối đe dọa đã được giảm thiểu (✓), giảm thiểu một phần (~) hay chưa (✗) ở từng cấp.

---

## 1. Mô hình hệ thống

### 1.1 Các tác nhân

| Tác nhân | Vai trò | Mức tin cậy |
| --- | --- | --- |
| Purchaser | Triển khai contract, chọn whitelist và tham số `G`, `H`, đặt deposit, trả tiền | Không tin cậy (có thể gian lận hoặc thông đồng) |
| Bidder (nhà cung cấp) | Gửi commitment, khóa AV-net, cryptogram theo từng bit, công bố kết quả thắng | Không tin cậy; giả định có ít nhất 2 bidder trung thực |
| Smart contract | Thay thế auctioneer: tổng hợp cryptogram, xác định giá, giữ tiền | Tin cậy về tính toàn vẹn thực thi, **không** giữ được bí mật |
| Miner / block builder / MEV searcher | Sắp xếp và đưa giao dịch vào block | Không tin cậy; quan sát được mempool |
| Người quan sát công khai | Đọc toàn bộ trạng thái on-chain | Bị động, không tin cậy |

### 1.2 Tài sản cần bảo vệ

| Tài sản | Thuộc tính cần đảm bảo |
| --- | --- |
| Giá thầu `bid_i` của bidder thua | Bí mật, kể cả sau khi đấu giá kết thúc |
| Randomness `r_i`, khóa bí mật `x_ij`, `s_ij` | Bí mật |
| Commitment `C_i`, khóa công khai `X_ij`, `S_ij` | Toàn vẹn, ràng buộc với đúng danh tính |
| Clearing price, danh tính winner | Đúng đắn, kiểm chứng công khai được |
| Deposit và khoản thanh toán (ETH) | Không bị khóa vĩnh viễn, không bị chiếm đoạt |
| Tính sẵn sàng của phiên đấu giá | Phiên phải kết thúc được |

### 1.3 Ranh giới tin cậy (trust boundaries)

```
 [Máy bidder: bid, r, x_ij, s_ij]          [Máy purchaser: hàm tạo H]
            |  (TB1: tx đã ký)                       |  (TB1)
            v                                        v
   +----------------- Mempool công khai (TB2: miner/MEV) -----------------+
            |                                        |
            v                                        v
   +------------------- Smart contract Auction.sol (TB3) -----------------+
   |  commitments, publicXs/Ss, bitCommitSums, clearingPrice, deposit    |
   +---------------------------------------------------------------------+
            |
            v
   [Thế giới thực: giao hàng, TB4 nằm ngoài chuỗi]
```

- **TB1:** dữ liệu bí mật rời máy bidder dưới dạng commitment hoặc cryptogram.
- **TB2:** giao dịch nằm trong mempool, có thể bị quan sát, sắp xếp lại hoặc kiểm duyệt trước khi được đưa vào block.
- **TB3:** contract chỉ kiểm tra những gì được lập trình. Mọi dữ liệu trên đó đều công khai.
- **TB4:** việc giao hàng nằm ngoài chuỗi. `finalize` hoàn toàn dựa vào lời của purchaser.

---

## 2. S - Spoofing (Giả mạo danh tính)

| ID | Mối đe dọa | Mức độ | Paper | Impl |
| --- | --- | --- | --- | --- |
| S1 | Mạo danh bidder hoặc purchaser | Low | ✓ | ✓ |
| S2 | Sao chép commitment rồi front-run `declareWinner` | High | ~ | ✗ |
| S3 | Purchaser tạo bidder Sybil trong whitelist | High | ✗ | ✗ |
| S4 | Tham số `H` giả mạo (purchaser biết `log_G H`) | Critical | ~ | ✗ |

**S1: Mạo danh bidder hoặc purchaser.** Mọi giao dịch đều được ký bằng khóa ECDSA của Ethereum. `addBidder` kiểm tra `whitelisted[msg.sender]`, còn các hàm khác dùng `onlyBidder` và `onlyPurchaser`. Rủi ro còn lại là lộ khóa ví. *Giảm thiểu:* ví phần cứng, hoặc tách khóa dùng cho đấu giá khỏi ví chính.

**S2: Sao chép commitment và front-run.** Commitment `C = bid·G + r·H` không gắn với danh tính người gửi. Một bidder thông đồng (hoặc một bidder biết rằng mình sẽ thua) có thể gửi `addBidder` với **cùng** `C` của nạn nhân (sao chép từ calldata hoặc mempool). Khi nạn nhân gọi `declareWinner(r)`, giá trị `r` lộ ra trong mempool. Kẻ tấn công front-run với cùng `r` và trở thành `winner`. Paper có NIZK chứng minh tri thức về `(bid, r)`, nhưng nếu proof không ràng buộc với `msg.sender` thì chính proof đó cũng sao chép được. *Giảm thiểu:* ràng buộc NIZK vào địa chỉ người gửi (đưa `msg.sender` vào challenge Fiat-Shamir), từ chối commitment trùng, và thay việc công bố `r` bằng ZK proof mở commitment gắn với `msg.sender`.

**S3: Sybil do purchaser.** Purchaser tự chọn whitelist, nên có thể đưa vào các địa chỉ do mình kiểm soát. SBRAC chỉ chống được thông đồng khi còn **ít nhất 2 bidder trung thực**. Với N = 4, chỉ cần purchaser kiểm soát 2 slot và thông đồng với 1 bidder là bidder trung thực còn lại rơi vào tình huống N-1 thông đồng. Khi đó cryptogram của bidder này bị tách ra được, và từng bit giá thầu bị lộ. Các slot Sybil còn có thể đóng vai shill bidder. *Giảm thiểu:* đăng ký mở (open registration) có KYC hoặc staking, giới hạn số slot purchaser được chỉ định, và yêu cầu N tối thiểu.

**S4: Tham số `H` giả mạo.** `H_POINT` được truyền vào constructor, và contract không tự tính lại nó. Nếu purchaser chọn `H = t·G` với `t` đã biết thì Pedersen commitment mất tính binding đối với bất kỳ ai biết `t`. Bidder thông đồng với purchaser khi đó mở được `C` thành *bất kỳ* clearing price nào (`r' = r + (bid - price)/t`) và chiếm vị trí winner. Paper giả định tham số được thiết lập đúng. *Giảm thiểu:* contract tự tính `H = MAP_FP_TO_G1(hash("SBRAC_H"))` (theo đúng comment trong mã) hoặc so sánh với hằng số, thay vì nhận `H` từ purchaser. `G` cũng phải được kiểm tra là generator chuẩn.

---

## 3. T - Tampering (Can thiệp dữ liệu)

| ID | Mối đe dọa | Mức độ | Paper | Impl |
| --- | --- | --- | --- | --- |
| T1 | Thay đổi bid sau khi commit | Low | ✓ | ✓ (nếu H đúng) |
| T2 | Cryptogram AV-net sai dạng (không phải `s·T` hay `x·T`) | Critical | ✓ (ZKP) | ✗ |
| T3 | Bit AV-net không nhất quán với commitment | High | ~ | ✗ |
| T4 | Gửi nhiều lần cho cùng một bit, gửi sai vòng | Critical | ✓ | ✗ |
| T5 | Lỗi thứ tự bit trong `clearingPriceBits` | High | n/a | ✗ |
| T6 | Rogue key: chọn `X_ij` thích ứng mà không biết `x_ij` | Medium | ✓ (ZKP) | ✗ |
| T7 | Điểm không thuộc subgroup bậc `r` | Medium | n/a | ✗ |
| T8 | Giá thầu ngoài miền `[0, 2^L)` | Low | ~ | ✗ |

**T1: Thay đổi bid sau khi commit.** Pedersen commitment là computationally binding dưới giả định DLP, với điều kiện không ai biết `log_G H` (xem S4). Contract không có hàm cập nhật commitment, nên đã gửi thì không đổi được.

**T2: Cryptogram sai dạng.** Contract cộng bất kỳ điểm G1 nào vào `bitCommitSums`. Bidder ác ý có thể gửi một điểm ngẫu nhiên, khiến tổng khác `O` và ép bit giá thành 0. Như vậy clearing price bị kéo xuống một giá trị *không ai đặt*, không ai mở được commitment, và phiên đấu giá bị kẹt (D3). Bidder ác ý cũng có thể gửi `-(tổng các cryptogram khác)` nếu những cryptogram đó đã lên chuỗi (vì không có thứ tự gửi), ép tổng bằng `O` và bit giá thành 1. Paper yêu cầu NIZK dạng OR ("cryptogram có dạng `x·T` hoặc `s·T`") cho mỗi vòng. *Giảm thiểu:* xác minh NIZK on-chain (CDS OR-proof trên BLS12-381) trước khi cộng.

**T3: Bit không nhất quán với commitment.** Ngay cả khi đã có OR-proof, bit được mã hóa trong AV-net vẫn không được chứng minh là khớp với bit của `bid` trong `C`. Bidder có thể "chơi" AV-net với một giá trị `b' < bid` để kéo giá xuống, rồi không mở được và bỏ cuộc. Phiên đấu giá không có winner. Paper xử lý bằng cách phạt deposit, nhưng implementation không có cơ chế phạt (D1). *Giảm thiểu:* commitment theo từng bit `C = Σ 2^(L-1-j)·C_j`, kèm proof liên kết `C_j` với cryptogram vòng j. Ngoài ra cần cơ chế slashing.

**T4: Gửi nhiều lần hoặc sai vòng.** Trong `submitBitCommitment` có hai TODO: không kiểm tra bidder đã gửi cho bit này chưa, và không kiểm tra vòng hiện tại. Hệ quả:
- Một bidder có thể gửi N lần, làm `bitCommitCounts == N` mà các bidder khác chưa tham gia. Kẻ tấn công một mình quyết định bit giá.
- Các lần gửi sau khi count vượt N vẫn thay đổi `bitCommitSums`, nhưng không còn tác dụng. Dữ liệu kiểm toán trở nên vô nghĩa.
- Bidder có thể gửi bit `j+1` trước khi bit `j` được công bố. Bidder trung thực cần biết kết quả bit `j` để quyết định đã thua hay chưa.

*Giảm thiểu:* `mapping(uint256 => mapping(address => bool)) submitted`, cùng biến `currentBit` chỉ tăng khi đủ N người gửi, và `require(_bitPosition == currentBit)`.

**T5: Lỗi thứ tự bit.** `clearingPriceBits.push(...)` đẩy bit theo **thứ tự hoàn thành**, không theo `_bitPosition`. Nếu bit 3 đủ N trước bit 0 (điều có thể xảy ra vì thiếu round gating), bit 3 sẽ nằm ở vị trí MSB, và `_bitsToPrice` cho ra giá sai. *Giảm thiểu:* gán `clearingPriceBits[_bitPosition] = bit` vào mảng có kích thước cố định, kết hợp với round gating ở T4.

**T6: Rogue key.** Không có proof-of-knowledge cho `X_ij = x_ij·G` và `S_ij = s_ij·H`. Bidder đăng ký cuối có thể chọn `X_ij` phụ thuộc vào khóa của người khác mà không biết `x_ij`. Ví dụ, chọn khóa sao cho tally key `T` của mình có cấu trúc đặc biệt, hoặc đăng ký `S_ij = X_ij` để hai cách mã hóa trùng nhau. Bidder đó vẫn tham gia được nhưng phá vỡ giả định bảo mật của AV-net. *Giảm thiểu:* xác minh Schnorr PoK cho từng `X_ij`, `S_ij` trong `addBidder`, ràng buộc với `msg.sender`.

**T7: Điểm ngoài subgroup.** Precompile `G1ADD` (0x0b) của EIP-2537 chỉ kiểm tra điểm có nằm trên đường cong, **không** kiểm tra subgroup. Cofactor của G1 trên BLS12-381 lớn khác 1, nên tồn tại điểm có thành phần bậc nhỏ. Nếu `X_ij`, commitment hoặc cryptogram chứa thành phần bậc nhỏ, phép kiểm tra `isInfinity` và tính đúng đắn của telescoping có thể bị ảnh hưởng, và có thể lộ `x_ij mod (bậc nhỏ)` qua cryptogram của bidder trung thực (small-subgroup attack). *Giảm thiểu:* kiểm tra subgroup on-chain (MSM 0x0c có kiểm tra subgroup, hoặc kiểm tra `r·P == O`), và để client off-chain (`@noble/curves`) gọi `assertValidity()` trên mọi điểm đọc từ chuỗi.

**T8: Bid ngoài miền.** Contract không ràng buộc `bid < 2^L`. Một bid `≥ 2^16` sẽ không bao giờ khớp với clearing price. Rủi ro thấp, vì người gây ra chỉ tự làm mình thua, nhưng đi kèm D3 nếu bidder đó cố ý gây nhiễu. *Giảm thiểu:* range proof, hoặc dùng commitment theo bit như T3.

---

## 4. R - Repudiation (Chối bỏ)

| ID | Mối đe dọa | Mức độ | Paper | Impl |
| --- | --- | --- | --- | --- |
| R1 | Bidder chối đã gửi commitment hoặc cryptogram | Low | ✓ | ✓ |
| R2 | Không quy được trách nhiệm khi cryptogram sai | High | ✓ | ✗ |
| R3 | Purchaser chối việc đã nhận hàng, không gọi `finalize` | High | ✗ | ✗ |
| R4 | Thiếu event để kiểm toán | Low | n/a | ✗ |

**R1: Chối đã gửi.** Giao dịch được ký và ghi bất biến trên blockchain, nên tính không thể chối bỏ (non-repudiation) đạt được theo đúng thiết kế.

**R2: Không quy được trách nhiệm.** Contract chỉ lưu **tổng** `bitCommitSums`, không lưu cryptogram của từng bidder. Hơn nữa, vì không có NIZK, ngay cả khi tái dựng lại từng cryptogram từ lịch sử calldata cũng **không chứng minh được** ai đã gửi giá trị sai (nếu không có `x_ij`, `s_ij` thì không phân biệt được cryptogram hợp lệ với cryptogram rác). Khi phiên bị kẹt, không có cơ sở để phạt đúng người. *Giảm thiểu:* lưu cryptogram theo `(bidder, bit)`, xác minh NIZK ngay khi gửi để giao dịch sai bị revert, và quy trách nhiệm cho bidder không gửi bằng timeout.

**R3: Tranh chấp giao hàng.** `finalize` chỉ do purchaser gọi. Purchaser có thể nhận hàng rồi chối và không bao giờ trả tiền. Ngược lại, winner có thể không giao hàng. Không có bằng chứng on-chain nào về việc giao hàng. *Giảm thiểu:* deadline cho `finalize`, sau đó winner tự rút tiền được. Ngoài ra có thể dùng oracle, trọng tài (Kleros), hoặc chữ ký xác nhận nhận hàng của purchaser.

**R4: Thiếu event.** Contract không phát event nào (`BidderAdded`, `BitSubmitted`, `BitDecided`, `WinnerDeclared`...). Kiểm toán vẫn làm được qua trace giao dịch nhưng khó, và việc kiểm chứng công khai kém thuận tiện hơn.

---

## 5. I - Information Disclosure (Lộ thông tin)

| ID | Mối đe dọa | Mức độ | Paper | Impl |
| --- | --- | --- | --- | --- |
| I1 | Lộ bid từ commitment | Low | ✓ | ✓ (nếu H đúng) |
| I2 | Thông đồng N-1 làm lộ bid của bidder trung thực | High | ✗ (giới hạn lý thuyết) | ✗ |
| I3 | Lộ bit khi tái sử dụng `x_ij`, `s_ij` hoặc dùng RNG yếu | High | ~ | ~ |
| I4 | Lộ `r` của winner qua mempool | Medium | ~ | ✗ |
| I5 | Kênh phụ qua hành vi: dừng gửi, thời điểm gửi, gas | Medium | ~ | ~ |
| I6 | Bid hòa (tie) làm lộ bid của người hòa thứ hai | Low | ✗ | ✗ |
| I7 | Lộ metadata: danh tính người tham gia | Low | ✗ | ✗ |

**I1: Lộ bid từ commitment.** Pedersen là perfectly hiding. Dù không gian bid chỉ có `2^16` giá trị, không thể brute-force `bid` từ `C` khi không biết `r`.

**I2: Thông đồng N-1.** Cryptogram của bidder `i` có dạng `x_i·T_i` hoặc `s_i·T_i`. Nếu N-1 bidder còn lại thông đồng và chia sẻ khóa `x_kj` của họ, họ tính được tổng các cryptogram của mình, tách được cryptogram của nạn nhân, rồi so sánh với `x_i·T_i`. Phép so sánh này làm được vì `T_i` là hàm của các `x_k` mà họ biết, nên họ tính được `x_i·T_i` từ `X_i` đã công khai. Từ đó họ biết toàn bộ bit của nạn nhân. Paper chỉ khẳng định chống được thông đồng khi còn ít nhất một bidder trung thực khác ngoài nạn nhân, tức tối đa N-2 kẻ thông đồng. Tình huống này được mô hình hóa trong `Collude_All_But_One` ([tamarin/proof_votestep.spthy](tamarin/proof_votestep.spthy)). Kết hợp với S3, ngưỡng này dễ bị vượt qua. *Giảm thiểu:* N đủ lớn, đăng ký mở, và nêu rõ giả định khi trình bày luận văn.

**I3: Tái sử dụng khóa hoặc RNG yếu.** Nếu `s_ij` bị lộ, bất kỳ ai cũng kiểm tra được cryptogram có bằng `s_ij·T_i` hay không, và biết bit `j`. Dùng lại `(x_ij, s_ij)` giữa hai phiên đấu giá cũng làm lộ thông tin khi so sánh hai phiên. Lớp `Bidder` dùng `utils.randomSecretKey()` (CSPRNG), nhưng khóa chỉ nằm trong bộ nhớ, không có quy trình hủy. *Giảm thiểu:* sinh khóa mới cho mỗi phiên và mỗi bit, xóa khóa sau khi kết thúc, không ghi log scalar.

**I4: Lộ `r` qua mempool.** `declareWinner(r)` mở hoàn toàn commitment của winner. Giá trị bid của winner vốn được công bố, nên việc này đúng thiết kế. Vấn đề là `r` xuất hiện trong mempool *trước khi* giao dịch được xác nhận, và đó là cơ sở của tấn công S2. *Giảm thiểu:* chứng minh ZK rằng `C - price·G` là bội của `H` (Schnorr PoK của `r`, ràng buộc `msg.sender`), không gửi `r` dạng rõ.

**I5: Kênh phụ.** Bidder đã thua tiếp tục gửi cryptogram bit 1, nên về mặt giá trị không phân biệt được với bidder còn đang dẫn. Tuy vậy:
- Một bidder ngừng gửi hoặc gửi chậm sau khi thua sẽ lộ thời điểm thua.
- Thứ tự và thời điểm gửi trong từng vòng có thể tương quan với trạng thái của bidder, nếu client tính toán theo nhánh khác nhau.
- Gas bằng nhau cho cả hai dạng cryptogram (cùng là một điểm G1), nên kênh gas là an toàn.

*Giảm thiểu:* tính trước cả hai cryptogram ngay sau Phase 2, gửi theo lịch cố định, và có deadline cho mỗi vòng.

**I6: Bid hòa.** Khi hai bidder có cùng bid thấp nhất, cả hai đều mở được commitment, và người gọi `declareWinner` trước sẽ thắng. Người còn lại biết bid của mình bằng clearing price. Nếu người đó cũng thử gọi, giao dịch revert ("Winner already declared"), nhưng calldata chứa `r` của họ đã công khai, nên bid của một người thua bị lộ. *Giảm thiểu:* quy tắc phân xử hòa rõ ràng (ví dụ ưu tiên index nhỏ hơn), và cảnh báo client không gửi `r` khi đã có winner.

**I7: Lộ metadata.** Whitelist, địa chỉ tham gia và số tiền deposit đều công khai. Không lộ giá thầu, nhưng lộ việc ai tham gia đấu giá, điều có thể nhạy cảm về mặt thương mại.

---

## 6. D - Denial of Service (Từ chối dịch vụ)

| ID | Mối đe dọa | Mức độ | Paper | Impl |
| --- | --- | --- | --- | --- |
| D1 | Bidder bỏ cuộc giữa Phase 3, phiên bị kẹt vĩnh viễn | Critical | ~ (phạt deposit) | ✗ |
| D2 | Bidder trong whitelist không bao giờ `addBidder` | Critical | ~ | ✗ |
| D3 | Clearing price không ai mở được (T2, T3, T8) | Critical | ~ | ✗ |
| D4 | Winner không gọi `declareWinner` | High | ~ | ✗ |
| D5 | Purchaser không gọi `refundLosers` hoặc `finalize` | Critical | ✗ | ✗ |
| D6 | Bidder là contract revert khi nhận ETH, chặn `refundLosers` | High | n/a | ✗ |
| D7 | Kiểm duyệt giao dịch bởi builder | Medium | ✗ | ✗ |
| D8 | Gas tăng theo N | Low | ✓ | ~ |

**D1 và D2: Kẹt phiên.** `N = whitelist.length` là cố định. Chỉ cần một bidder không join hoặc không gửi cryptogram cho một bit là `bitCommitCounts` không bao giờ đạt N. Phiên đấu giá dừng hẳn, và toàn bộ deposit của purchaser cùng N bidder bị khóa **vĩnh viễn**, vì không có hàm rút tiền nào. Paper giả định có cơ chế tịch thu deposit, nhưng không có deadline thì không xác định được ai vi phạm. *Giảm thiểu:* deadline cho từng phase và từng vòng. Hết hạn thì tịch thu deposit của người không gửi, hoàn tiền cho những người còn lại, rồi hủy phiên hoặc chạy lại với tập bidder mới. Lưu ý không thể chỉ loại bỏ bidder vắng mặt giữa chừng, vì tally key `T_i` phụ thuộc vào toàn bộ tập khóa.

**D3: Clearing price không ai mở được.** Xảy ra khi có cryptogram rác (T2), bit không nhất quán (T3), hoặc bid ngoài miền (T8). Phiên chạy hết Phase 3 nhưng không có winner, và tiền tiếp tục bị khóa. *Giảm thiểu:* NIZK, cộng với deadline cho `declareWinner`. Quá hạn thì tịch thu deposit của tất cả những ai không chứng minh được rằng bid của mình lớn hơn clearing price (paper đề xuất mở commitment hoặc proof cho từng người).

**D4: Winner không công bố.** Winner có thể đổi ý sau khi biết giá. Ràng buộc kinh tế (deposit) chỉ có hiệu lực khi có deadline và cơ chế tịch thu.

**D5: Purchaser giữ tiền.** `refundLosers` và `finalize` đều là `onlyPurchaser`. Purchaser chỉ cần không gọi là bidder thua không lấy lại được deposit và winner không được trả tiền. Đây là quyền lực đơn phương mâu thuẫn với mục tiêu "decentralization". *Giảm thiểu:* cho phép bidder thua tự rút deposit (pull) ngay sau khi winner được xác định, và cho winner nhận tiền sau deadline nếu purchaser không phản đối.

**D6: Push-payment griefing.** `refundLosers` lặp qua tất cả bidder và `require(ok)` cho từng lần gửi. Một bidder là contract có `receive()` revert sẽ làm cả giao dịch thất bại mãi mãi. Hệ quả là không ai được hoàn tiền và `finalize` cũng không chạy được, vì nó yêu cầu `isRefunded`. *Giảm thiểu:* pull-payment pattern (`withdraw()` theo từng người).

**D7: Kiểm duyệt.** Một builder hoặc validator có thể trì hoãn giao dịch của một bidder để vượt deadline (nếu có), khiến bidder trung thực bị phạt oan. *Giảm thiểu:* deadline đủ dài (nhiều block), cân nhắc dùng private mempool.

**D8: Gas tăng theo N.** Chi phí mỗi bidder là O(L), không phụ thuộc N, nhưng `refundLosers` và `getPublicXs` là O(N) hoặc O(N·L). Với N nhỏ (4) thì không có vấn đề. Với N lớn cần kiểm tra block gas limit.

---

## 7. E - Elevation of Privilege (Leo thang đặc quyền)

| ID | Mối đe dọa | Mức độ | Paper | Impl |
| --- | --- | --- | --- | --- |
| E1 | Một bidder một mình quyết định bit giá (qua T4) | Critical | ✓ | ✗ |
| E2 | Bidder thua trở thành winner (qua S2, S4) | Critical | ~ | ✗ |
| E3 | Purchaser có đặc quyền quá mức | High | ✗ | ✗ |
| E4 | Purchaser đồng thời là bidder | Medium | ✗ | ✗ |
| E5 | Reentrancy trong các hàm thanh toán | Low | n/a | ✓ |
| E6 | Người ngoài whitelist tham gia | Low | ✓ | ✓ |

**E1: Một bidder quyết định bit giá.** Vì thiếu kiểm tra double-submit (T4), một bidder có thể có quyền của cả N bidder: gửi N cryptogram tùy ý và quyết định trọn vẹn clearing price.

**E2: Bidder thua thành winner.** Có hai con đường: sao chép commitment rồi front-run (S2), hoặc biết trapdoor của `H` (S4). Cả hai đều dẫn đến việc người không có bid thấp nhất nhận hợp đồng và tiền thanh toán. Lemma `winner_has_lowest_bid` và `loser_never_opens` trong Tamarin chỉ đúng dưới giả định `H` trung thực và commitment gắn với danh tính.

**E3: Đặc quyền purchaser.** Purchaser chọn whitelist (S3), chọn `H` (S4), và nắm quyền duy nhất với dòng tiền (D5, R3). Trên thực tế, purchaser đóng vai một "auctioneer" bán tin cậy, trái với mục tiêu loại bỏ auctioneer. *Giảm thiểu:* cố định tham số trong mã, đăng ký mở, timeout và pull-payment.

**E4: Purchaser đồng thời là bidder.** Không có `require(!whitelisted[purchaser])`. Purchaser có thể tự đặt giá thấp (shill), hoặc dùng slot đó để đạt ngưỡng thông đồng (I2). *Giảm thiểu:* chặn trong constructor. Tuy vậy, cách này không ngăn được Sybil qua địa chỉ khác.

**E5: Reentrancy.** `refundLosers` đặt `isRefunded = true` và `finalize` đặt `auctionEnded = true` *trước* khi gọi `call`, đúng theo mẫu checks-effects-interactions, nên không có reentrancy. Nên thêm `ReentrancyGuard` để phòng ngừa.

**E6: Người ngoài whitelist.** `addBidder` kiểm tra whitelist, và các hàm Phase 3-4 dùng `onlyBidder`.

---

## 8. Tổng hợp

### 8.1 Ma trận mối đe dọa theo phase

| Phase | S | T | R | I | D | E |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Deploy | S3, S4 | - | - | I7 | - | E3, E4 |
| 2. AddBidder | S2 | T1, T6, T7, T8 | - | I1 | D2 | E6 |
| 3. Bit rounds | - | T2, T3, T4, T5 | R2, R4 | I2, I3, I5 | D1, D3, D7 | E1 |
| 4. DeclareWinner | S2 | - | - | I4, I6 | D4 | E2 |
| 5. Refund | - | - | - | - | D5, D6 | E5 |
| 6. Finalize | - | - | R3 | - | D5 | E3 |

### 8.2 Ưu tiên khắc phục cho implementation

| Ưu tiên | Biện pháp | Giải quyết |
| --- | --- | --- |
| 1 | Round gating và chống double-submit: `submitted[bit][addr]`, `currentBit`, gán bit theo index | T4, T5, E1 |
| 2 | Cố định `G`, `H` trong contract (tính bằng `MAP_FP_TO_G1` hoặc dùng hằng số) | S4, E2 |
| 3 | Deadline cho từng phase và vòng, slashing, pull-payment | D1-D6, R3, E3 |
| 4 | Xác minh NIZK on-chain: PoK cho `X`, `S`, `C`; OR-proof cho cryptogram; tất cả ràng buộc `msg.sender` | T2, T6, S2, R2 |
| 5 | Thay `declareWinner(r)` bằng ZK proof mở commitment | S2, I4, I6 |
| 6 | Kiểm tra subgroup cho mọi điểm đầu vào (on-chain và off-chain) | T7 |
| 7 | Liên kết bit AV-net với commitment (commitment theo bit hoặc range proof) | T3, T8 |
| 8 | Event cho mọi thay đổi trạng thái; chặn purchaser trong whitelist | R4, E4 |

### 8.3 Giới hạn nội tại của protocol (không khắc phục được bằng implementation)

1. **Ngưỡng thông đồng N-2:** đây là giới hạn của AV-net. N-1 kẻ thông đồng luôn biết được bid của người còn lại (I2).
2. **Tính sẵn sàng phụ thuộc vào tất cả bidder:** AV-net yêu cầu mọi bidder tham gia mọi vòng. Một người bỏ cuộc buộc phải chạy lại phiên (D1). Deposit chỉ là răn đe kinh tế, không bảo đảm phiên hoàn thành.
3. **Lộ thông tin khi hòa:** clearing price là giá trị chung, nên các bidder hòa đều biết mình hòa (I6).
4. **Tranh chấp ngoài chuỗi:** việc giao hàng (TB4) cần oracle hoặc trọng tài. Blockchain không tự giải quyết được (R3).
5. **Clearing price lộ dần theo từng vòng:** mọi người quan sát được prefix của giá thắng ngay trong quá trình đấu giá. Điều này không làm lộ bid thua, nhưng cho phép bidder biết sớm mình thua và có động cơ bỏ cuộc (liên quan D1).
