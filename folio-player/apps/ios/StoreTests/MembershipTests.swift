import StoreKit
import StoreKitTest
import XCTest

@testable import AnimeApp

final class MembershipTests: XCTestCase {
    @MainActor
    func testBothProductsCarryReaderIdentityThroughPurchase() async throws {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "Folio", withExtension: "storekit"))
        let session = try SKTestSession(contentsOf: file)
        session.disableDialogs = true
        session.clearTransactions()
        defer { session.clearTransactions() }

        let membership = StoreMembership()
        await membership.load()
        XCTAssertEqual(membership.products.map(\.id), StoreMembership.identifiers)
        let owner = UUID()
        for product in membership.products {
            session.clearTransactions()
            let purchase = try await product.purchase(options: [.appAccountToken(owner)])
            guard case .success(.verified(let transaction)) = purchase else {
                return XCTFail("Expected a verified local transaction for " + product.id)
            }
            XCTAssertEqual(transaction.appAccountToken, owner)
            XCTAssertEqual(transaction.productType, .autoRenewable)
            XCTAssertNotNil(transaction.expirationDate)
            await transaction.finish()
            var restored: [UInt64] = []
            for await result in Transaction.currentEntitlements {
                if case .verified(let entitlement) = result, entitlement.appAccountToken == owner {
                    restored.append(entitlement.id)
                }
            }
            XCTAssertEqual(restored, [transaction.id])
        }
    }
}
