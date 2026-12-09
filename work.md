# Việc còn lại cho luận văn

Cập nhật: 2026-12-09. Phần lõi (giao thức, contract, NIZK, Tamarin, gas) đã xong.

## Nên làm (chương đánh giá còn thiếu dữ liệu)

1. **Chốt phiên bản chính.** Hiện có hai nhánh:
   - `feature/seal`: lưu điểm trên storage;
   - `feature/gas-calldata`: lưu hash, commit `e8d6328`.

   Cần quyết định nhánh nào là bản chính của luận văn, merge vào `master`, rồi commit `tamarin/auction.spthy` (mô hình reverse) và `tamarin/oracle.py`. Cập nhật `instructions.MD` cho G1.
2. **Đo thời gian tính toán phía client.** Đo thời gian sinh proof khi đăng ký (`registrationProofs`) và mỗi vòng (`round`), và thời gian kiểm tra off-chain, với c = 16.
3. **Quy gas ra chi phí thực.**
   - Đổi sang ETH/USD theo vài mức gas price, nêu rõ giả định.
   - So với giới hạn gas của một block (`addBidder` 4,6M so với khoảng 45M).
   - Đặt cạnh số liệu của SEAL/SBRAC nếu các bài đó có báo cáo.
4. **Bảng so sánh với các công trình liên quan.**
   - Tính chất: có cần auctioneer hay không, quyền riêng tư của bid thua, phát hiện được ai gian lận, kiểm chứng hình thức.
   - Độ phức tạp.
   - So với SEAL, SBRAC và một vài auction on-chain khác.
5. **Lập luận cho mức deposit.** Deposit phải lớn hơn lợi ích của việc bỏ ngang hoặc của việc phối hợp với purchaser. Hiện deposit là con số tùy ý.

## Nên có (tăng độ thuyết phục)

6. **Deploy lên testnet** (Sepolia đã có EIP-2537 từ bản nâng cấp Pectra). Chạy một cuộc đấu giá nhỏ và ghi lại các transaction hash.
7. **Chạy Slither và `solidity-coverage`** (đã có trong devDependencies), rồi ghi kết quả vào phần đánh giá bảo mật.
8. **Viết phần mô hình đe dọa và giả định ở mức code.**
   - Front-running khi hòa giá, MEV.
   - Quản lý khóa phía client.
   - Giả định về độ sống (liveness) của bidder trung thực.

   Phần này nối kết quả Tamarin với hiện thực.
9. **Viết README để tái lập kết quả.** README chỉ cách chạy test, `yarn gas` và các lệnh Tamarin kèm giới hạn tài nguyên.

## Tùy chọn (hoặc đưa vào "Future work")

- Đo gas với c khác 16 (ví dụ 8 và 32) để thấy chi phí tăng tuyến tính theo c.
- Gộp lần kiểm tra proof khi đăng ký thành một batch, hoặc dùng lại Stage 1 với proof 1-out-of-2 để giảm chi phí.
- Mở rộng mô hình Tamarin: n hoặc c lớn hơn, bỏ giả định ideal proof.

## Viết luận văn

- Nguồn cho từng chương:

  | Chương | Nguồn |
  |---|---|
  | Thiết kế | `instructions.MD` |
  | Kiểm chứng hình thức | `tamarin_report.md`, `tamarin_report_vi.md`, `tamarin_summary.md` |
  | Chi phí | `gas/comparison.md`, `gas/nizk.md`, `gas/nizk-storage.md` |

- Chương "Limitations" cần nêu:
  - Tamarin chỉ chạy với n = 4, c = 3.
  - π_ij và π_lose được mô hình là ideal proof.
  - Privacy được chứng minh trên mô hình rút gọn.
  - Accountability dựa trên các restriction (quy tắc blame của contract và giả định bidder trung thực phản hồi kịp).

## Thứ tự đề xuất

Làm mục 1 và 2 trước: nhanh, và cho thêm số liệu trực tiếp cho report.
